/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealJsonField, FIELD_AAD } from "@/lib/field-encryption";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import { ERASE_MODELS } from "@/lib/data-subject-rights/inventory";
import { PRIMARY_EXPORT_POLICIES, type ExportPolicy } from "@/lib/data-subject-rights/primary-export";
import { EXPORT_POLICIES, validateExportPolicy } from "@/lib/data-subject-rights/export-fields";
import {
  projectExportRow, maskExportJson, maskExportText, EXPORT_PROJECTION_LIMITS,
  EXPORT_PROJECTION_KNOWN_LIMITS,
} from "@/lib/data-subject-rights/export-projection";

const subject = { emails: ["ada@example.com"], phones: ["+14156283471"], clerkUserIds: ["user_ada"] };
const bob = "bob@example.com";
const phone = "2025550198";
const date = new Date("2026-01-02T03:04:05.000Z");
const mixed = `Ada met Bob Brown and Unknown Third; ${bob}; +1 (202) 555-0198; ADA@example.com`;
const expectedPrimary: Record<string, string> = {
  Registration: "id firstName lastName email phone organization jobTitle status registrationSource smsConsent smsConsentAt checkInAt paidAmountCents isScholarship isMediaCredential createdAt",
  RegistrationAnswer: "id value createdAt updatedAt",
  ScholarshipApplication: "id firstName lastName email phone organization categoryDetail careerSituation whyAttending linkedinUrl xHandle referredBy selfIdGender selfIdRaceEthnicity selfIdDisability employmentStatus homeState status createdAt updatedAt",
  VirtualRegistration: "id firstName lastName email organization joinedAt leftAt watchTimeSeconds createdAt",
  TicketOrder: "id purchaserFirstName purchaserLastName purchaserEmail billingCompany billingContactName billingEmail billingAddress taxId amountCents currency paymentMethod paymentStatus dueAt paidAt createdAt updatedAt",
  GroupSeat: "id inviteEmail claimedAt revokedAt createdAt updatedAt",
  CfpSubmission: "id firstName lastName email bio photoUrl organization jobTitle linkedinUrl xHandle youtubeUrl websiteUrl talkTitle talkAbstract trackPreference slidesUrl videoUrl speakerNotes travelNeeds travelDetails avNeeds shirtSize status createdAt updatedAt",
  SpeakerComm: "id recipientEmail recipientName commType subject body status sentAt openedAt scheduledFor createdAt",
  VolunteerProfile: "id email emailNormalized name phone interests availability skills otherHelp internalNotes status statusUpdatedAt createdAt updatedAt",
  VolunteerBenefitGrant: "id labelSnapshot conditionsSnapshot status fulfilledAt createdAt updatedAt",
};
function fixture(policy: ExportPolicy): Record<string, unknown> {
  return Object.fromEntries(Object.entries(policy.fields).map(([key, treatment]) => {
    const kind = typeof treatment === "string" ? treatment.replace(/\?$/, "") : "enum";
    const value = typeof treatment === "object" ? treatment.values[0]
      : kind === "date" ? date : kind === "boolean" ? true
      : kind === "integer" || kind === "number" ? 12 : kind === "email" ? subject.emails[0]
      : kind === "phone" ? "(415) 628-3471" : kind === "json" ? { [bob]: mixed }
      : kind === "strings" ? [mixed] : kind === "handle" ? "raw-private-id" : mixed;
    return [key, value];
  }));
}
function project(model: string, overrides: Record<string, unknown> = {}, ordinal = 1) {
  const policy = EXPORT_POLICIES.find(p => p.model === model)!;
  return projectExportRow(model, { ...fixture(policy), ...overrides }, subject, ordinal);
}
function assertNoForeignContacts(value: unknown) {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(bob);
  expect(serialized).not.toContain(phone);
  expect(serialized).not.toContain("202) 555-0198");
}
afterEach(() => vi.unstubAllEnvs());

describe("pure catalog export projection", () => {
  it("declares exactly the ten primary models and 42 owned coverage policies", () => {
    expect(PRIMARY_EXPORT_POLICIES.map(p => p.model).sort()).toEqual([...ERASE_MODELS].sort());
    expect(EXPORT_POLICIES.map(p => p.model).sort()).toEqual([
      ...ERASE_MODELS, ...COVERAGE_MODELS.filter(p => p.ownership === "owned").map(p => p.model),
    ].sort());
    expect(new Set(EXPORT_POLICIES.map(p => p.model)).size).toBe(52);
  });
  it.each(Object.entries(expectedPrimary))("projects exact primary keys: %s", (model, keys) => {
    expect(Object.keys(project(model)).sort()).toEqual(keys.split(" ").sort());
  });
  it.each(EXPORT_POLICIES)("projects $model without raw ids, extras, contacts or source writes", policy => {
    const input = { ...fixture(policy), claimToken: "secret-token", actorId: "foreign-account", relation: { email: bob } };
    const before = structuredClone(input);
    const output = projectExportRow(policy.model, input, subject, 3);
    expect(Object.keys(output).sort()).toEqual([...policy.exportFields].sort());
    expect(input).toEqual(before);
    expect(output).not.toHaveProperty("claimToken");
    expect(output).not.toHaveProperty("relation");
    expect(JSON.stringify(output)).not.toContain("raw-private-id");
    if (policy.exportFields.includes("id")) expect(output.id).toBe("row-3");
    assertNoForeignContacts(output);
    for (const [field, treatment] of Object.entries(policy.fields)) {
      if (treatment === "text" || treatment === "text?") {
        expect(output[field], `${policy.model}.${field}`).toBe(policy.shared ? "[redacted]"
          : "Ada met Bob Brown and Unknown Third; [redacted]; [redacted]; ada@example.com");
      }
    }
  });
  it.each(["Event", "Organization", "QueueRoutingRule", "VolunteerWaiverAcceptance", "Sponsor", "__proto__", "Unknown"])(
    "rejects whole excluded or unknown model %s", model => expect(() => projectExportRow(model, {}, subject, 1)).toThrow("EXPORT_PROJECTION_INVALID"),
  );
  it("limits linked rows to the explicitly owned columns", () => {
    expect(Object.keys(project("Session", { title: "Bob Brown", speakerBlurb: bob }))).toEqual([
      "speakerName", "speakerTitle", "speakerCompany", "speakerBio", "speakerPhoto", "speakerXHandle", "speakerLinkedin",
    ]);
    expect(Object.keys(project("DirectoryConnection", { toRegistrationId: "Bob Brown" }))).toEqual(["source", "createdAt"]);
    expect(Object.keys(project("MessageBlock", { blockedRegistrationId: "Bob Brown" }))).toEqual(["createdAt"]);
  });
  it("rejects missing fields, accessors, invalid handles, unknown treatments and policy widening", () => {
    const policy = EXPORT_POLICIES.find(p => p.model === "Registration")!;
    const row = fixture(policy);
    delete row.firstName;
    expect(() => projectExportRow("Registration", row, subject, 1)).toThrow("EXPORT_PROJECTION_INVALID");
    Object.defineProperty(row, "firstName", { get() { throw new Error("accessor executed"); } });
    expect(() => projectExportRow("Registration", row, subject, 1)).toThrow("EXPORT_PROJECTION_INVALID");
    for (const ordinal of [0, -1, NaN, Infinity, 1.5]) expect(() => project("Registration", {}, ordinal)).toThrow();
    const fields = { ...policy.fields };
    delete fields.firstName;
    expect(() => validateExportPolicy({ ...policy, fields })).toThrow();
    expect(() => validateExportPolicy({ ...policy, fields: { ...policy.fields, firstName: "unknown" } } as unknown as ExportPolicy)).toThrow();
    expect(() => validateExportPolicy({ ...policy, exportFields: [...policy.exportFields, "claimToken"], fields: { ...policy.fields, claimToken: "text" } })).toThrow();
    expect(() => validateExportPolicy({ ...policy, delegate: "event" })).toThrow();
    expect(() => validateExportPolicy({ ...policy, model: "NewPersonalModel" })).toThrow();
  });
  it("validates typed scalars without coercion and preserves null only where declared", () => {
    expect(project("Registration", { paidAmountCents: 1234, smsConsent: false, phone: null })).toMatchObject({ paidAmountCents: 1234, smsConsent: false, phone: null, createdAt: date.toISOString() });
    for (const value of [NaN, Infinity, "1234", 1.2, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => project("Registration", { paidAmountCents: value })).toThrow();
    }
    for (const overrides of [{ smsConsent: "true" }, { createdAt: new Date(NaN) }, { createdAt: date.toISOString() }, { firstName: null }, { status: "Bob Brown" }]) {
      expect(() => project("Registration", overrides)).toThrow();
    }
  });
  it("does not learn identifiers from a row and canonicalizes exact verified identifiers", () => {
    expect(project("Registration", { email: " ADA@EXAMPLE.COM ", phone: "Bob: 415-628-3471", clerkUserId: "user_bob" })).toMatchObject({ email: "ada@example.com", phone: "[redacted]" });
    expect(project("Registration", { email: bob, phone })).toMatchObject({ email: "[redacted]", phone: "[redacted]" });
    expect(project("Registration", { phone: "(415) 628-3471" }).phone).toBe("14156283471");
    expect(subject).toEqual({ emails: ["ada@example.com"], phones: ["+14156283471"], clerkUserIds: ["user_ada"] });
  });
  it.each(["purchaser", "billing", "both"])("checks TicketOrder %s ownership independently", direction => {
    const purchaser = direction !== "billing";
    const billing = direction !== "purchaser";
    const output = project("TicketOrder", {
      currency: "usd",
      purchaserEmail: purchaser ? "ada@example.com" : bob,
      purchaserFirstName: purchaser ? "Ada" : "Bob Brown", purchaserLastName: purchaser ? "Lovelace" : "Brown",
      billingEmail: billing ? "ADA@example.com" : bob,
      billingCompany: billing ? "Ada Inc" : "Bob Brown", billingContactName: billing ? "Ada" : "Bob Brown",
      billingAddress: billing ? "Ada address" : "Bob Brown", taxId: billing ? "subject-tax" : "Bob Brown",
    });
    expect(output.purchaserFirstName).toBe(purchaser ? "Ada" : "[redacted]");
    expect(output.billingContactName).toBe(billing ? "Ada" : "[redacted]");
    expect(output.taxId).toBe(billing ? "subject-tax" : "[redacted]");
    expect(output.amountCents).toBe(12);
    expect(JSON.stringify(output)).not.toContain("Bob Brown");
    assertNoForeignContacts(output);
  });
  it("rejects a TicketOrder with neither party owned", () => {
    expect(() => project("TicketOrder", { purchaserEmail: bob, billingEmail: bob })).toThrow();
  });
  it("states the amended name-only and JSON structure limits for the later artifact", () => {
    expect(EXPORT_PROJECTION_KNOWN_LIMITS.join(" ")).toContain("#421");
    expect(EXPORT_PROJECTION_KNOWN_LIMITS.join(" ")).toMatch(/name-only/i);
    expect(EXPORT_PROJECTION_KNOWN_LIMITS.join(" ")).toMatch(/structure/i);
    expect(project("CfpSubmission", { bio: "I collaborated with Unknown Third" }).bio).toBe("I collaborated with Unknown Third");
  });
});

describe("foreign contact tokens in owned text", () => {
  it.each([
    ["jose\u0301@example.com", "[redacted]"],
    ["संपर्क@डाटामेल.भारत", "[redacted]"],
    ["bob@exa\u0301mple.com", "[redacted]"],
    ["email=bob%40example.com", "email=[redacted]"],
    ['"bob smith"@example.com', "[redacted]"],
    ["bob\u00ad@example.com", "[redacted]"],
    ["bob\u200b@example.com", "[redacted]"],
    ["bob@exam\u200dple.com", "[redacted]"],
    ["bob=tag@example.com", "[redacted]"],
  ])("masks complete Unicode, encoded and quoted mailboxes: %s", (input, expected) => {
    expect(maskExportText(input, subject)).toBe(expected);
  });
  it("canonicalizes subject email across NFC/NFD in text, typed fields and shared JSON", () => {
    for (const email of ["josé@example.com", "jose\u0301@example.com"]) {
      const identity = { ...subject, emails: [email] };
      expect(maskExportText("JOSÉ@example.com; jose\u0301@example.com", identity)).toBe("josé@example.com; josé@example.com");
      expect(maskExportJson("jose\u0301@example.com", identity)).toBe("josé@example.com");
      const policy = EXPORT_POLICIES.find(p => p.model === "Registration")!;
      expect(projectExportRow("Registration", { ...fixture(policy), email: "jose\u0301@example.com" }, identity, 1).email).toBe("josé@example.com");
    }
    expect(maskExportText("email=ADA%40example.com", subject)).toBe("email=ada@example.com");
  });
  it.each([
    "202/555/0198", "202_555_0198", "202,555,0198", "202–555–0198", "202—555—0198",
    "202‑555‑0198", "202‒555‒0198", "202\t555\t0198", "202\u00a0555\u00a00198",
    "202\u2003555\u20030198", "202\n5550198", "202\r\n5550198",
    "٢٠٢٥٥٥٠١٩٨", "۲۰۲۵۵۵۰۱۹۸", "２０２５５５０１９８", "２０２／５５５／０１９８", "0000123",
  ])("masks the export phone vocabulary: %s", input => {
    expect(maskExportText(`call ${input} please`, subject)).toBe("call [redacted] please");
  });
  it.each([
    "born 1990-01-02 at 10:30", "born 1990/01/02 at 10:30:45", "1990-01-02T10:30:45.000Z",
    "1990/01/02 10:30", "address 192.168.100.200", "short 123456", "202\n\n555019",
  ])("preserves excluded dates, times, IPv4 and short or separate runs: %s", input => {
    expect(maskExportText(input, subject)).toBe(input);
  });
  it("does not let excluded dates or IPs hide adjacent phones", () => {
    expect(maskExportText("2025550198 1990-01-02 202/555/0198", subject)).toBe("[redacted] 1990-01-02 [redacted]");
    expect(maskExportText("192.168.100.200 202_555_0198", subject)).toBe("192.168.100.200 [redacted]");
    expect(maskExportText("999.999.999.999", subject)).toBe("[redacted]");
  });
  it("recognizes subject phones after Unicode normalization and export separators", () => {
    expect(maskExportText("+١٤١٥٦٢٨٣٤٧١; ＋１（４１５）６２８－３４７１; 415/628/3471", subject)).toBe("14156283471; 14156283471; 14156283471");
  });
  it.each([
    ["ref 1234567ab89 202 555 0198", "ref [redacted] [redacted]"],
    ["ticket 20261128A1 (202) 555-0198", "ticket [redacted] [redacted]"],
    ["+14156283471a1.202.555.0198", "[redacted].[redacted]"],
  ])("rescans after consumed alphanumeric tails: %s", (input, expected) => {
    expect(maskExportText(input, subject)).toBe(expected);
  });
  it.each([
    "bob@example.com", "BOB@EXAMPLE.COM", "notada@example.com", "ada@example.com.evil", "bob+tag@example.com",
    "2025550198", "202-555-0198", "+ 44 555 123 4567", "%2B442079460958", "555.123.4567.8901",
    "415 628 3471 962", "#2025550198", "phone_2025550198", "2025550198x2", "0000442079460958",
  ])("redacts the whole foreign token %s", token => {
    expect(maskExportText(`before ${token} after`, subject)).toBe("before [redacted] after");
  });
  it("does not split a numeric mailbox into a phone token", () => {
    const numeric = { ...subject, emails: ["2025550198@example.com"] };
    expect(maskExportText("Contact 2025550198@example.com", numeric)).toBe("Contact 2025550198@example.com");
    expect(maskExportText("2025550198 123@example.com", subject)).toBe("[redacted] [redacted]");
  });
  it("keeps exact subject tokens but never a subject suffix in a different phone", () => {
    expect(maskExportText("ADA@example.com and +1 (415) 628-3471", subject)).toBe("ada@example.com and 14156283471");
    expect(maskExportText("+44 415 628 3471", subject)).toBe("[redacted]");
    expect(maskExportText("14156283471", { ...subject, phones: ["4156283471"] })).toBe("4156283471");
    expect(maskExportText("4156283471", { ...subject, phones: ["14156283471"] })).toBe("[redacted]");
  });
});

describe("owned answers, lists and JSON", () => {
  it.each([["RegistrationAnswer", "value"], ["VolunteerProfile", "interests"], ["DirectoryProfile", "interests"], ["CrmContact", "tags"], ["CrmContact", "roleHints"]])(
    "retains the subject's strings in %s.%s", (model, field) => {
      expect(project(model, { [field]: ["vegetarian", "Ada met Bob Brown", "call bob@example.com or 202/555/0198", "ADA@example.com"] })[field])
        .toEqual(["vegetarian", "Ada met Bob Brown", "call [redacted] or [redacted]", "ada@example.com"]);
    },
  );
  it.each([["DirectoryProfile", "fieldVisibility"], ["AttendeeConsent", "scope"], ["CeParticipantProfile", "requestedBodies"], ["CeParticipantProfile", "licenseIdsJson"]])(
    "retains owned %s.%s values and non-identifier keys", (model, field) => {
      const input = { preference: "vegetarian", enabled: true, count: 3, unset: null, recipients: { "bob@example.com": "call 202_555_0198", "ADA@example.com": "Ada" } };
      const before = structuredClone(input);
      expect(project(model, { [field]: input })[field]).toEqual({ entries: [
        { key: "preference", value: "vegetarian" }, { key: "enabled", value: true },
        { key: "count", value: 3 }, { key: "unset", value: null },
        { key: "recipients", value: { entries: [
          { key: "[redacted]", value: "call [redacted]" }, { key: "ada@example.com", value: "Ada" },
        ] } },
      ] });
      expect(input).toEqual(before);
    },
  );
  it("preserves owned JSON collisions and masks contact-shaped keys", () => {
    expect(project("AttendeeConsent", { scope: null }).scope).toBe(null);
    expect(project("AttendeeConsent", { scope: { "bob@example.com": "one", "eve@example.com": "two", "202/555/0198": "three" } }).scope)
      .toEqual({ entries: [{ key: "[redacted]", value: "one" }, { key: "[redacted]", value: "two" }, { key: "[redacted]", value: "three" }] });
  });
  it("masks phone-shaped numeric owned JSON values", () => {
    expect(project("AttendeeConsent", { scope: [2025550198, 1234567, 3, true, null] }).scope)
      .toEqual(["[redacted]", "[redacted]", 3, true, null]);
  });
  it("charges decrypted answer strings and arrays to the row's limits", () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const seal = (value: unknown) => sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(project("RegistrationAnswer", { value: seal(["vegetarian", "bob@example.com"]) }).value).toEqual(["vegetarian", "[redacted]"]);
    expect(() => project("RegistrationAnswer", { value: seal("a".repeat(EXPORT_PROJECTION_LIMITS.text)) })).not.toThrow();
    expect(() => project("RegistrationAnswer", { value: seal("a".repeat(EXPORT_PROJECTION_LIMITS.text + 1)) })).toThrow("EXPORT_PROJECTION_INVALID");
    expect(() => project("RegistrationAnswer", { value: seal(Array(EXPORT_PROJECTION_LIMITS.nodes - 4).fill("a")) })).not.toThrow();
    expect(() => project("RegistrationAnswer", { value: seal(Array(EXPORT_PROJECTION_LIMITS.nodes - 3).fill("a")) })).toThrow("EXPORT_PROJECTION_INVALID");
    const leaf = "a".repeat(EXPORT_PROJECTION_LIMITS.text);
    expect(() => project("RegistrationAnswer", { value: seal(Array(16).fill(leaf)) })).toThrow("EXPORT_PROJECTION_INVALID");
  });
});

describe("shared JSON keys and leaves", () => {
  it.each([["AuditLog", "diff"], ["DomainEvent", "payload"], ["BugReport", "pageContext"]])(
    "M1: sanitizes nested recipient keys in %s.%s", (model, field) => {
      const input = { recipients: { [bob]: "sent" } };
      const before = structuredClone(input);
      expect(project(model, { [field]: input })[field]).toEqual({ entries: [
        { key: "_redacted_1", value: { entries: [{ key: "_redacted_1", value: "[redacted]" }] } },
      ] });
      expect(input).toEqual(before);
    },
  );
  it("preserves entries after canonical-key collisions without leaking dynamic names", () => {
    const input = JSON.parse('{"ADA@example.com":"ada@example.com","ada@example.com":"user_ada","Bob Brown":{"__proto__":"bob@example.com","constructor":"Unknown Third"},"2025550198":2025550198}');
    const output = maskExportJson(input, subject) as { entries: { key: string; value: unknown }[] };
    expect(output.entries.filter(e => e.key === "ada@example.com")).toEqual([
      { key: "ada@example.com", value: "ada@example.com" }, { key: "ada@example.com", value: "user_ada" },
    ]);
    expect(output.entries).toHaveLength(4);
    expect(JSON.stringify(output)).not.toMatch(/Bob Brown|Unknown Third|__proto__|constructor|2025550198/);
    expect(Object.prototype).not.toHaveProperty("polluted");
  });
  it("validates context keys independently and masks unknown scalars and mixed leaves", () => {
    expect(maskExportJson({ type: "Bob Brown", action: mixed, entityType: bob, createdAt: "not-a-date", updatedAt: date.toISOString(), timestamp: date.toISOString(), other: [mixed, 2025550198, true, null, "Unknown Third", " ADA@example.com "] }, subject)).toEqual({ entries: [
      { key: "type", value: "[redacted]" }, { key: "action", value: "[redacted]" },
      { key: "entityType", value: "[redacted]" }, { key: "createdAt", value: "[redacted]" },
      { key: "updatedAt", value: date.toISOString() }, { key: "timestamp", value: date.toISOString() },
      { key: "_redacted_7", value: ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "[redacted]", "ada@example.com"] },
    ] });
    expect(maskExportJson({ type: { [bob]: "ada@example.com" } }, subject)).toEqual({ entries: [
      { key: "type", value: { entries: [{ key: "_redacted_1", value: "ada@example.com" }] } },
    ] });
  });
  it("masks nullable JSON and rejects answer/list accessors before evaluating them", () => {
    expect(project("AuditLog", { diff: null }).diff).toBe("[redacted]");
    expect(() => project("RegistrationAnswer", { value: undefined })).toThrow("EXPORT_PROJECTION_INVALID");
    let reads = 0;
    const values = ["Ada"];
    Object.defineProperty(values, "0", { enumerable: true, get() { reads += 1; return bob; } });
    expect(() => project("VolunteerProfile", { interests: values })).toThrow("EXPORT_PROJECTION_INVALID");
    expect(reads).toBe(0);
  });
  it("bounds aggregate JSON text as well as individual leaves", () => {
    const leaf = "a".repeat(EXPORT_PROJECTION_LIMITS.text);
    const count = EXPORT_PROJECTION_LIMITS.totalText / leaf.length;
    expect(() => maskExportJson(Array(count).fill(leaf), subject)).not.toThrow();
    expect(() => maskExportJson([...Array(count).fill(leaf), "a"], subject)).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it("rejects unsupported shapes, cycles, accessors and sparse/custom arrays", () => {
    const cyclic: unknown[] = []; cyclic.push(cyclic);
    const accessor = Object.defineProperty({}, "name", { enumerable: true, get() { throw new Error("accessor executed"); } });
    const custom = Object.assign(["ada@example.com"], { secret: bob });
    for (const value of [cyclic, accessor, custom, new Array(2), new Date(), new Map(), new Set(), /x/, undefined, BigInt(1), Symbol(), () => 1, { value: Infinity }]) {
      expect(() => maskExportJson(value, subject)).toThrow("EXPORT_PROJECTION_INVALID");
    }
  });
  it("fails at the exact depth, node and text limits without truncation", () => {
    const nest = (depth: number): unknown => depth === 0 ? "ada@example.com" : [nest(depth - 1)];
    expect(() => maskExportJson(nest(EXPORT_PROJECTION_LIMITS.depth), subject)).not.toThrow();
    expect(() => maskExportJson(nest(EXPORT_PROJECTION_LIMITS.depth + 1), subject)).toThrow();
    expect(() => maskExportJson(Array(EXPORT_PROJECTION_LIMITS.nodes - 1).fill(null), subject)).not.toThrow();
    expect(() => maskExportJson(Array(EXPORT_PROJECTION_LIMITS.nodes).fill(null), subject)).toThrow();
    expect(maskExportText("a".repeat(EXPORT_PROJECTION_LIMITS.text), subject)).toHaveLength(EXPORT_PROJECTION_LIMITS.text);
    expect(() => maskExportText("a".repeat(EXPORT_PROJECTION_LIMITS.text + 1), subject)).toThrow();
    expect(() => maskExportJson({ ["a".repeat(EXPORT_PROJECTION_LIMITS.text + 1)]: null }, subject)).toThrow();
  });
  it("decrypts answers before projection and never emits ciphertext or decryption errors", () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const value = { [bob]: "Unknown Third", ["ADA@example.com"]: "ada@example.com" };
    const sealed = sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(project("RegistrationAnswer", { value: sealed }).value).toEqual({ entries: [
      { key: "[redacted]", value: "Unknown Third" }, { key: "ada@example.com", value: "ada@example.com" },
    ] });
    const plain = "My dietary answer; call bob@example.com";
    expect(project("RegistrationAnswer", { value: sealJsonField(plain, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE) }).value).toBe("My dietary answer; call [redacted]");
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    expect(() => project("RegistrationAnswer", { value: sealed })).toThrow("EXPORT_PROJECTION_INVALID");
  });
});
