/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealJsonField, FIELD_AAD } from "@/lib/field-encryption";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import { ERASE_MODELS } from "@/lib/data-subject-rights/inventory";
import { PRIMARY_EXPORT_POLICIES, type ExportPolicy } from "@/lib/data-subject-rights/export-fields";
import { EXPORT_POLICIES, validateExportPolicy } from "@/lib/data-subject-rights/export-fields";
import {
  projectExportRow, maskExportJson, EXPORT_PROJECTION_LIMITS,
  EXPORT_PROJECTION_KNOWN_LIMITS, type ExportProvenance,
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
  CfpSubmission: "id firstName lastName email bio photoUrl organization jobTitle linkedinUrl xHandle youtubeUrl websiteUrl talkTitle talkAbstract trackPreference slidesUrl videoUrl speakerNotes coPresentersJson travelNeeds travelDetails avNeeds shirtSize status createdAt updatedAt",
  SpeakerComm: "id recipientEmail recipientName commType subject body status sentAt openedAt scheduledFor createdAt",
  VolunteerProfile: "id email emailNormalized name phone interests availability skills otherHelp internalNotes status statusUpdatedAt createdAt updatedAt",
  VolunteerBenefitGrant: "id labelSnapshot conditionsSnapshot status fulfilledAt createdAt updatedAt",
};
function fixture(policy: ExportPolicy): Record<string, unknown> {
  return Object.fromEntries(Object.entries(policy.fields).map(([key, treatment]) => {
    const kind = (typeof treatment === "string" ? treatment : "kind" in treatment ? treatment.kind : "enum").replace(/\?$/, "");
    const value = typeof treatment === "object" && "values" in treatment ? treatment.values[0]
      : kind === "date" ? date : kind === "boolean" ? true
      : kind === "integer" || kind === "number" ? 12 : kind === "email" ? subject.emails[0]
      : kind === "phone" ? "(415) 628-3471" : kind === "json" ? { [bob]: mixed }
      : kind === "strings" ? [mixed] : kind === "handle" ? "raw-private-id" : mixed;
    return [key, value];
  }));
}
function fixtureProvenance(policy: ExportPolicy): ExportProvenance {
  return Object.values(policy.fields).some(field => field === "email" || field === "email?")
    ? { by: "email", rowCreatedAt: date } : { by: "parent", parentTransferredAt: null, rowCreatedAt: date };
}
function project(model: string, overrides: Record<string, unknown> = {}, ordinal = 1, provenance?: ExportProvenance) {
  const policy = EXPORT_POLICIES.find(p => p.model === model)!;
  return projectExportRow(model, { ...fixture(policy), registrationId: "subject", questionId: "diet", question: { label: "Dietary needs" }, ...overrides }, subject, ordinal, provenance ?? fixtureProvenance(policy));
}
afterEach(() => vi.unstubAllEnvs());

describe("pure catalog export projection", () => {
  it("declares exactly the ten primary models and 42 owned coverage policies", () => {
    expect(PRIMARY_EXPORT_POLICIES.map(p => p.model).sort()).toEqual([...ERASE_MODELS].sort());
    expect(EXPORT_POLICIES.map(p => p.model).sort()).toEqual([
      ...ERASE_MODELS, ...COVERAGE_MODELS.filter(p => p.ownership === "owned").map(p => p.model),
    ].sort());
    // Preserve the original catalog and require the #881 addition exactly once.
    const established = EXPORT_POLICIES.filter(p => p.model !== "CommunityPartnerOrganizer");
    expect(new Set(established.map(p => p.model)).size).toBe(52);
    expect(EXPORT_POLICIES.filter(p => p.model === "CommunityPartnerOrganizer")).toHaveLength(1);
    expect(new Set(EXPORT_POLICIES.map(p => p.model)).size).toBe(53);
  });
  it.each(Object.entries(expectedPrimary))("projects exact primary keys: %s", (model, keys) => {
    expect(Object.keys(project(model)).sort()).toEqual(keys.split(" ").sort());
  });
  it.each(EXPORT_POLICIES.map(policy => [policy.model, policy] as const))("projects %s without raw ids, extras or source writes", (_model, policy) => {
    const input = { ...fixture(policy), claimToken: "secret-token", actorId: "foreign-account", relation: { email: bob } };
    const before = structuredClone(input);
    const output = projectExportRow(policy.model, input, subject, 3, fixtureProvenance(policy));
    expect(Object.keys(output).sort()).toEqual([...policy.exportFields].sort());
    expect(input).toEqual(before);
    expect(output).not.toHaveProperty("claimToken");
    expect(output).not.toHaveProperty("relation");
    expect(JSON.stringify(output)).not.toContain("raw-private-id");
    if (policy.exportFields.includes("id")) expect(output.id).toBe("row-3");
    for (const [field, treatment] of Object.entries(policy.fields)) {
      if (typeof treatment === "object" && "kind" in treatment && treatment.kind.startsWith("text")) {
        expect(output[field], `${policy.model}.${field}`).toBe(treatment.authored !== "other" ? mixed : "[redacted]");
      }
    }
  });
  it.each(["Event", "Organization", "QueueRoutingRule", "VolunteerWaiverAcceptance", "Sponsor", "__proto__", "Unknown"])(
    "rejects whole excluded or unknown model %s", model => expect(() => projectExportRow(model, {}, subject, 1, { by: "email", rowCreatedAt: date })).toThrow("EXPORT_PROJECTION_INVALID"),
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
    expect(() => projectExportRow("Registration", row, subject, 1, { by: "email", rowCreatedAt: date })).toThrow("EXPORT_PROJECTION_INVALID");
    Object.defineProperty(row, "firstName", { get() { throw new Error("accessor executed"); } });
    expect(() => projectExportRow("Registration", row, subject, 1, { by: "email", rowCreatedAt: date })).toThrow("EXPORT_PROJECTION_INVALID");
    for (const ordinal of [0, -1, NaN, Infinity, 1.5]) expect(() => project("Registration", {}, ordinal)).toThrow();
    const fields = { ...policy.fields };
    delete fields.firstName;
    expect(() => validateExportPolicy({ ...policy, fields })).toThrow();
    expect(() => validateExportPolicy({ ...policy, fields: { ...policy.fields, firstName: "unknown" } } as unknown as ExportPolicy)).toThrow();
    expect(() => validateExportPolicy({ ...policy, exportFields: [...policy.exportFields, "claimToken"], fields: { ...policy.fields, claimToken: "email" } })).toThrow();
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
    expect(project("Registration", { email: " ADA@EXAMPLE.COM ", phone: "Bob: 2025550198", clerkUserId: "user_bob" })).toMatchObject({ email: "ada@example.com", phone: "[redacted]" });
    expect(project("Registration", { email: bob, phone })).toMatchObject({ email: "[redacted]", phone: "[redacted]" });
    expect(project("Registration", { phone: "(415) 628-3471" }).phone).toBe("14156283471");
    expect(subject).toEqual({ emails: ["ada@example.com"], phones: ["+14156283471"], clerkUserIds: ["user_ada"] });
  });
  it.each([
    ["purchaser only", "ada@example.com", "bob@example.com", true, false],
    ["billing only", "bob@example.com", "ada@example.com", false, true],
    ["both", "ada@example.com", "ADA@example.com", true, true],
    ["neither", "bob@example.com", "carol@example.com", false, false],
  ] as const)("checks TicketOrder %s ownership", (_label, purchaserEmail, billingEmail, purchaser, billing) => {
    const overrides = { purchaserEmail, billingEmail, purchaserFirstName: "Ada", purchaserLastName: "Lovelace",
      billingCompany: "Bob Inc", billingContactName: "Bob Brown", billingAddress: "Bob's address", taxId: "Bob-tax" };
    if (!purchaser && !billing) {
      expect(() => project("TicketOrder", overrides)).toThrow("EXPORT_PROJECTION_INVALID");
      return;
    }
    expect(project("TicketOrder", overrides)).toMatchObject({
      purchaserFirstName: purchaser ? "Ada" : "[redacted]", purchaserLastName: purchaser ? "Lovelace" : "[redacted]",
      purchaserEmail: purchaser ? "ada@example.com" : "[redacted]", billingEmail: billing ? "ada@example.com" : "[redacted]",
      billingCompany: purchaser ? "Bob Inc" : "[redacted]", billingContactName: purchaser ? "Bob Brown" : "[redacted]",
      billingAddress: purchaser ? "Bob's address" : "[redacted]", taxId: purchaser ? "Bob-tax" : "[redacted]", amountCents: 12,
    });
  });
  it("retains only exact subject identifiers in billing text for a billing-only subject", () => {
    expect(project("TicketOrder", { purchaserEmail: bob, billingEmail: "ada@example.com",
      billingContactName: " ADA@EXAMPLE.COM ", taxId: "user_ada" })).toMatchObject({
      billingContactName: "ada@example.com", taxId: "user_ada", billingCompany: "[redacted]",
    });
  });
  it("states exactly the coordinator disclosure", () => {
    expect(EXPORT_PROJECTION_KNOWN_LIMITS).toEqual([
      "Subject and identity fields are exported as stored only when caller-supplied provenance establishes ownership by email or Clerk id, directly or through an authorized parent, and the row is not a pre-transfer child. Such content may include third-party details. Rows with a createdAt field are rejected if provenance omits its creation time or supplies a different time. Phone-only matches and rows created at or before a parent transfer use the strict allowlist for those fields. Rows without a createdAt field and without provenance creation time also use that strict allowlist after a parent transfer. Billing text is exported as stored only to the purchaser under those ownership rules; billing-contact-only subjects receive the strict allowlist. TicketOrder requires a matching purchaser or billing email regardless of provenance. Other free text and payloads retain only whole subject identifiers and canonical four-digit-year ISO timestamps under JSON date keys; other JSON scalars are masked. Declared scalar and enum fields use their separate allowlists, and nullable text may remain null; name-only matching is not attempted. Sealed values require a field-specific opener and otherwise are never emitted. Unsealed scalar text exceeding the per-string limit or starting with the sealed prefix is masked; structured payload, decryption, and aggregate-limit failures reject the row.",
    ]);
  });
  it("charges decrypted answer strings and arrays to the row's limits", () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const seal = (value: unknown) => sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(project("RegistrationAnswer", { value: seal(["vegetarian", "bob@example.com"]) }).value).toEqual(["vegetarian", "bob@example.com"]);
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
      expect(() => project("DirectoryProfile", { fieldVisibility: value })).toThrow("EXPORT_PROJECTION_INVALID");
      expect(() => project("RegistrationAnswer", { value })).toThrow("EXPORT_PROJECTION_INVALID");
    }
  });
  it("fails at the exact depth, node and text limits without truncation", () => {
    const nest = (depth: number): unknown => depth === 0 ? "ada@example.com" : [nest(depth - 1)];
    expect(() => maskExportJson(nest(EXPORT_PROJECTION_LIMITS.depth), subject)).not.toThrow();
    expect(() => maskExportJson(nest(EXPORT_PROJECTION_LIMITS.depth + 1), subject)).toThrow();
    expect(() => maskExportJson(Array(EXPORT_PROJECTION_LIMITS.nodes - 1).fill(null), subject)).not.toThrow();
    expect(() => maskExportJson(Array(EXPORT_PROJECTION_LIMITS.nodes).fill(null), subject)).toThrow();
    expect(project("CfpSubmission", { bio: "a".repeat(EXPORT_PROJECTION_LIMITS.text) }).bio).toHaveLength(EXPORT_PROJECTION_LIMITS.text);
    expect(project("CfpSubmission", { bio: "a".repeat(EXPORT_PROJECTION_LIMITS.text + 1) }).bio).toBe("[redacted]");
    expect(maskExportJson({ ["a".repeat(EXPORT_PROJECTION_LIMITS.text + 1)]: null }, subject)).toEqual({ entries: [{ key: "_redacted_1", value: "[redacted]" }] });
  });
  it.each(['Preferences', ''])('opens authenticated sealed answers after a label change: %s (#534)', label => {
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    const value = sealJsonField('private answer', FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(project('RegistrationAnswer', { value, question: { label } }).value).toBe('private answer');
  });
  it("decrypts answers before projection and never emits ciphertext or decryption errors", () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const value = { [bob]: "Unknown Third", ["ADA@example.com"]: "ada@example.com" };
    const sealed = sealJsonField(value, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(project("RegistrationAnswer", { value: sealed }).value).toEqual({ "bob@example.com": "Unknown Third", "ADA@example.com": "ada@example.com" });
    const plain = "My dietary answer; call bob@example.com";
    expect(project("RegistrationAnswer", { value: sealJsonField(plain, FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE) }).value).toBe("My dietary answer; call bob@example.com");
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    expect(() => project("RegistrationAnswer", { value: sealed })).toThrow("EXPORT_PROJECTION_INVALID");
  });
});

describe("coordinator authorship rules", () => {
  it("exports subject prose byte-for-byte", () => {
    const text = '$1,250,000; born 1990-01-02. "Call Bob Brown at bob@example.com or +45 20.25.55.01"';
    expect(project("CfpSubmission", { talkAbstract: text }).talkAbstract).toBe(text);
    expect(project("RegistrationAnswer", { value: [text, "2025-55-01 98"] }).value).toEqual([text, "2025-55-01 98"]);
  });
  it("masks organizer prose and CRM lists completely", () => {
    expect(project("VolunteerProfile", { internalNotes: "Bob Brown +45 20.25.55.01" }).internalNotes).toBe("[redacted]");
    expect(project("CrmContact", { tags: ["Bob Brown", "2025-55-01 98"] }).tags).toEqual(["[redacted]", "[redacted]"]);
  });
  const authoredFields = EXPORT_POLICIES.flatMap(policy => Object.entries(policy.fields).flatMap(([field, treatment]) =>
    typeof treatment === "object" && "authored" in treatment ? [{ model: policy.model, field, treatment }] : []));
  it.each(authoredFields.filter(({ treatment }) => treatment.authored === "other").map(item => [`${item.model}.${item.field}`, item] as const))(
    "strictly projects other-authored %s", (_label, { model, field, treatment }) => {
      const foreign = ["bob@example.com", "Bob Brown", "2025550198", "+1 (202) 555-0198", "202/555/0198", "+45 20.25.55.01", "2025-55-01 98"];
      for (const value of foreign) {
        const input = treatment.kind.startsWith("json") ? { [value]: value }
          : treatment.kind === "strings" ? [value] : value;
        const output = project(model, { [field]: input });
        expect(output[field]).toEqual(treatment.kind.startsWith("json")
          ? { entries: [{ key: "_redacted_1", value: "[redacted]" }] }
          : treatment.kind === "strings" ? ["[redacted]"] : "[redacted]");
        // Replace subject-authored fixture content before checking the entire serialized row.
        const policy = EXPORT_POLICIES.find(p => p.model === model)!;
        const clean = Object.fromEntries(Object.entries(fixture(policy)).map(([name, original]) => [name,
          typeof policy.fields[name] === "object" && "authored" in policy.fields[name] && policy.fields[name].authored !== "other"
            ? (Array.isArray(original) ? ["own"] : "own") : original]));
        const serialized = JSON.stringify(projectExportRow(model, { ...clean, [field]: input }, subject, 1, fixtureProvenance(policy)));
        for (const token of foreign) expect(serialized).not.toContain(token);
      }
    },
  );
  it.each(authoredFields.filter(({ treatment }) => treatment.authored !== "other").map(item => [`${item.treatment.authored} ${item.model}.${item.field}`, item] as const))(
    "round-trips %s", (_label, { model, field, treatment }) => {
      const text = '$1,250,000; born 1990-01-02. "Bob said hello." bob@example.com +45 20.25.55.01 e\u0301\r\n';
      const value = treatment.kind === "strings" ? [text, "ADA@example.com"]
        : treatment.kind.startsWith("json") ? { [text]: [text, true, 2025550198, null] } : text;
      expect(project(model, { [field]: value })[field]).toEqual(value);
    },
  );
  it("copies 16k quoted prose within a generous linear-work budget", () => {
    const value = '"@ $1,250,000 born 1990-01-02. '.repeat(600).slice(0, 16_384);
    const started = performance.now();
    for (let i = 0; i < 100; i++) expect(project("CfpSubmission", { talkAbstract: value }).talkAbstract).toBe(value);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it("canonicalizes only whole subject identifiers in other fields", () => {
    expect(project("VolunteerProfile", { internalNotes: " ADA@EXAMPLE.COM " }).internalNotes).toBe("ada@example.com");
    expect(project("CrmContact", { tags: [" ADA@EXAMPLE.COM ", "(415) 628-3471", "user_ada", "Contact ada@example.com"] }).tags)
      .toEqual(["ada@example.com", "14156283471", "user_ada", "[redacted]"]);
    expect(maskExportJson({ " ADA@EXAMPLE.COM ": "(415) 628-3471" }, subject))
      .toEqual({ entries: [{ key: "ada@example.com", value: "14156283471" }] });
  });
});


describe("round-three literal regressions", () => {
  it("masks organizer-editable volunteer text and unopened CE licenses", () => {
    expect(project("VolunteerProfile", { name: "Ada", interests: ["Bob Brown"], availability: "Bob's schedule",
      skills: "Bob's skills", otherHelp: "Bob's help" })).toMatchObject({ name: "Ada", interests: ["[redacted]"],
      availability: "[redacted]", skills: "[redacted]", otherHelp: "[redacted]" });
    expect(project("CeParticipantProfile", { licenseIdsJson: "enc:v1:sealed-license" }).licenseIdsJson).toBe("[redacted]");
  });
  const verbatimFields = EXPORT_POLICIES.flatMap(policy => Object.entries(policy.fields).flatMap(([field, treatment]) =>
    typeof treatment === "object" && "authored" in treatment && treatment.authored !== "other" ? [{ model: policy.model, field, treatment }] : []));
  it.each(verbatimFields.map(item => [`${item.model}.${item.field}`, item] as const))("never emits sealed values in %s", (_label, { model, field, treatment }) => {
    const sealed = "enc:v1:sealed-private-value";
    const value = treatment.kind === "strings" ? [sealed] : treatment.kind.startsWith("json") ? { nested: sealed } : sealed;
    if (treatment.kind.startsWith("text")) expect(project(model, { [field]: value })[field]).toBe("[redacted]");
    else expect(() => project(model, { [field]: value })).toThrow("EXPORT_PROJECTION_INVALID");
    if (treatment.kind.startsWith("json")) expect(() => project(model, { [field]: { [sealed]: "value" } })).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it("limits verbatim strings individually and charges structured input to the total budget", () => {
    const long = "x".repeat(16_385);
    expect(project("VolunteerProfile", { internalNotes: long }).internalNotes).toBe("[redacted]");
    expect(project("VolunteerProfile", { interests: [long] }).interests).toEqual(["[redacted]"]);
    expect(project("TicketOrder", { purchaserEmail: bob, billingCompany: long }).billingCompany).toBe("[redacted]");
    expect(maskExportJson([long], subject)).toEqual(["[redacted]"]);
    expect(project("Registration", { firstName: long }).firstName).toBe("[redacted]");
    expect(project("TicketOrder", { billingCompany: long }).billingCompany).toBe("[redacted]");
    expect(() => maskExportJson(["x".repeat(262_145)], subject)).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it.each([
    ["(415) 628-3471", "14156283471"], ["+1 (415) 628-3471", "14156283471"],
    ["001 415 628 3471", "14156283471"], ["415.628-3471", "14156283471"],
    ["Bob Brown (415) 628-3471", "[redacted]"], ["+41 56 28 34 71", "[redacted]"],
    ["0041 56 28 34 71", "[redacted]"], ["(0041) 56 28 34 71", "[redacted]"],
    ["0.0.41.56.28.34.71", "[redacted]"], ["415/628/3471", "[redacted]"],
    ["415\n6283471", "[redacted]"], ["415+6283471", "[redacted]"],
    [" ADA@EXAMPLE.COM ", "ada@example.com"], ["Bob <ada@example.com>", "[redacted]"],
    ["Call ada@example.com", "[redacted]"], ["ada@example.com.evil", "[redacted]"],
  ])("matches only a whole identifier leaf: %s", (value, expected) => {
    expect(project("VolunteerProfile", { internalNotes: value }).internalNotes).toBe(expected);
    expect(maskExportJson({ [value]: value }, subject)).toEqual({ entries: [{ key: expected === "[redacted]" ? "_redacted_1" : expected, value: expected }] });
  });
  it.each([
    ["CommPreference", "channel", ["email", "sms", "push"]],
    ["CommPreference", "category", ["transactional", "marketing", "event_updates", "community"]],
    ["Invitee", "status", ["INVITED", "OPENED", "REGISTERED", "SUPPRESSED"]],
    ["BugReport", "status", ["OPEN", "TRIAGED", "CLOSED"]],
  ] as const)("exports code-owned vocabulary %s.%s", (model, field, values) => {
    for (const value of values) expect(project(model, { [field]: value })[field]).toBe(value);
    expect(project(model, { [field]: "Bob Brown" })[field]).toBe("[redacted]");
  });
  it.each([
    ["4156283471", "+41 56 28 34 71", "[redacted]"],
    ["4156283471", "+1 415 628 3471", "4156283471"],
    ["+45 20 25 55 01", "+1 4520255501", "[redacted]"],
    ["+45 20 25 55 01", "14520255501", "[redacted]"],
    ["+45 20 25 55 01", "+45 20.25.55.01", "4520255501"],
    ["+45 20 25 55 01", "0045 20.25.55.01", "4520255501"],
  ])("keeps the country of subject phone %s when matching %s", (ownPhone, value, expected) => {
    expect(maskExportJson(value, { ...subject, phones: [ownPhone] })).toBe(expected);
  });
  it("applies the verbatim limit to exact subject account identifiers too", () => {
    const clerkId = "user_" + "a".repeat(16_380);
    expect(() => maskExportJson(clerkId, { ...subject, clerkUserIds: [clerkId] })).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it("keeps currency and statuses without a closed vocabulary masked", () => {
    expect(project("TicketOrder", { currency: "usd" }).currency).toBe("[redacted]");
    expect(project("GroupOrder", { currency: "usd" }).currency).toBe("[redacted]");
    expect(project("CfpReviewer", { status: "ACTIVE" }).status).toBe("[redacted]");
    expect(project("EventMember", { status: "ACTIVE" }).status).toBe("[redacted]");
  });
});


describe("round-four ownership provenance", () => {
  it.each([
    ["CrmContact", { firstName: "Bob", lastName: "Brown", companyName: "Bob Inc", jobTitle: "CEO" },
      { firstName: "[redacted]", lastName: "[redacted]", companyName: "[redacted]", jobTitle: "[redacted]" }],
    ["VolunteerSignup", { name: "Bob Brown", notes: "Bob's private notes" }, { name: "[redacted]", notes: "[redacted]" }],
    ["BroadcastRecipient", { name: "Bob Brown", error: "Bob's private error" }, { name: "[redacted]", error: "[redacted]" }],
    ["CommPreference", {}, {}],
  ] as const)("masks phone-only ownership in %s", (model, input, expected) => {
    const output = project(model, { ...input, email: bob, phone: "(415) 628-3471" }, 1, { by: "phone-only", rowCreatedAt: date });
    expect(output).toMatchObject({ ...expected, email: "[redacted]", phone: "14156283471" });
    expect(JSON.stringify(output)).not.toContain("Bob");
  });
  it.each([undefined, null, new Date("2026-01-01T00:00:00.000Z"), date])("rejects missing provenance time or masks pre-transfer children with createdAt %s", rowCreatedAt => {
    const provenance: ExportProvenance = { by: "parent", parentTransferredAt: date, rowCreatedAt };
    if (rowCreatedAt == null) {
      for (const model of ["RegistrationAnswer", "DirectoryProfile"]) {
        expect(() => project(model, {}, 1, provenance)).toThrow(new Error("EXPORT_PROJECTION_INVALID"));
      }
      return;
    }
    expect(project("RegistrationAnswer", { value: "Bob's private answer", ...(rowCreatedAt ? { createdAt: rowCreatedAt } : {}) }, 1, provenance).value).toBe("[redacted]");
    expect(project("DirectoryProfile", { ...(rowCreatedAt ? { createdAt: rowCreatedAt } : {}), fieldVisibility: { bio: true }, bio: "Bob Brown", interests: ["Bob's interests"],
      photoUrl: "Bob's photo", xHandle: "Bob", linkedinUrl: "Bob's LinkedIn", websiteUrl: "Bob's site", githubUrl: "Bob's GitHub" }, 1, provenance))
      .toMatchObject({ fieldVisibility: { entries: [{ key: "_redacted_1", value: "[redacted]" }] }, bio: "[redacted]",
        interests: ["[redacted]"], photoUrl: "[redacted]", xHandle: "[redacted]", linkedinUrl: "[redacted]", websiteUrl: "[redacted]", githubUrl: "[redacted]" });
  });
  it.each([
    { by: "clerk", rowCreatedAt: date }, { by: "parent", parentTransferredAt: null, rowCreatedAt: date },
    { by: "parent", parentTransferredAt: date, rowCreatedAt: new Date("2026-01-03T00:00:00.000Z") },
  ] satisfies ExportProvenance[])("preserves answers for proven current ownership: %j", provenance => {
    expect(project("RegistrationAnswer", { value: "Ada's answer mentions Bob", ...("rowCreatedAt" in provenance ? { createdAt: provenance.rowCreatedAt } : {}) }, 1, provenance).value).toBe("Ada's answer mentions Bob");
  });
  it.each([undefined, null, {}, { by: "unknown" }, { by: "parent" },
    { by: "parent", parentTransferredAt: undefined }, { by: "email", unexpected: true }, { by: "parent", parentTransferredAt: "2026-01-01" },
    { by: "parent", parentTransferredAt: new Date(NaN) }, { by: "parent", rowCreatedAt: new Date(NaN) }])(
    "rejects missing or invalid provenance: %j", provenance => {
      const row = fixture(EXPORT_POLICIES.find(p => p.model === "Registration")!);
      expect(() => projectExportRow("Registration", row, subject, 1, provenance as ExportProvenance)).toThrow("EXPORT_PROJECTION_INVALID");
    });
  it("decrypts transfer-owned answers before applying the ownership restriction", () => {
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const value = sealJsonField(["Bob Brown", "ada@example.com"], FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
    expect(() => project("RegistrationAnswer", { value }, 1, { by: "parent", parentTransferredAt: date }))
      .toThrow(new Error("EXPORT_PROJECTION_INVALID"));
    expect(project("RegistrationAnswer", { value }, 1, { by: "parent", parentTransferredAt: date, rowCreatedAt: date }).value)
      .toEqual(["[redacted]", "ada@example.com"]);
    expect(project("RegistrationAnswer", { value, createdAt: new Date(date.getTime() + 1) }, 1, { by: "parent", parentTransferredAt: date, rowCreatedAt: new Date(date.getTime() + 1) }).value)
      .toEqual(["Bob Brown", "ada@example.com"]);
  });
  it("rejects provenance accessors without executing them", () => {
    let reads = 0;
    const provenance = Object.defineProperty({}, "by", { enumerable: true, get() { reads++; return "email"; } });
    expect(() => project("Registration", {}, 1, provenance as ExportProvenance)).toThrow("EXPORT_PROJECTION_INVALID");
    expect(reads).toBe(0);
  });
  it("requires provenance even when omitted by an untyped caller", () => {
    const row = fixture(EXPORT_POLICIES.find(p => p.model === "Registration")!);
    // @ts-expect-error Provenance is required for every row.
    expect(() => projectExportRow("Registration", row, subject, 1)).toThrow("EXPORT_PROJECTION_INVALID");
  });
});


describe("round-four scalar regressions", () => {
  it.each(["newsletter_karma:community", "sponsor_data_sharing", "recording_photo_release"])("masks open consent purpose %s", purpose => {
    expect(project("AttendeeConsent", { purpose }).purpose).toBe("[redacted]");
  });
  it("masks sealed Lead identity fields without aborting the row", () => {
    expect(project("Lead", { firstName: "enc:v1:sealed-first", lastName: "enc:v1:sealed-last",
      companyName: "enc:v1:sealed-company", jobTitle: "enc:v1:sealed-title" })).toMatchObject({
      firstName: "[redacted]", lastName: "[redacted]", companyName: "[redacted]", jobTitle: "[redacted]", email: "ada@example.com",
    });
  });
  it("never emits an email-shaped sealed value even if supplied as a subject identifier", () => {
    const email = "enc:v1:sealed@example.com";
    const identity = { ...subject, emails: [email] };
    const row = { ...fixture(EXPORT_POLICIES.find(p => p.model === "Registration")!), email };
    expect(() => projectExportRow("Registration", row, identity, 1, { by: "email", rowCreatedAt: date })).toThrow("EXPORT_PROJECTION_INVALID");
    expect(() => maskExportJson(email, identity)).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it.each(["createdAt", "updatedAt", "timestamp"])("accepts only four-digit-year ISO timestamps in %s", key => {
    for (const value of ["+012345-01-02T03:04:05.000Z", "-000001-01-02T03:04:05.000Z", "2026-02-30T03:04:05.000Z", "2026-01-02"]) {
      expect(maskExportJson({ [key]: value }, subject)).toEqual({ entries: [{ key, value: "[redacted]" }] });
    }
    expect(maskExportJson({ [key]: "2026-01-02T03:04:05.000Z" }, subject)).toEqual({ entries: [{ key, value: "2026-01-02T03:04:05.000Z" }] });
  });
});


describe("round-four fixed phone identity", () => {
  it.each([
    ["+14156283471", "14156283471"], ["4156283471", "4156283471"], ["+41 56 283 471", "[redacted]"],
    ["0014156283471", "[redacted]"], ["14156283471", "[redacted]"],
  ])("matches the whole national leaf for subject %s", (ownPhone, expected) => {
    const identity = { ...subject, phones: [ownPhone] };
    const row = { ...fixture(EXPORT_POLICIES.find(p => p.model === "CrmContact")!), phone: "(415) 628-3471" };
    expect(projectExportRow("CrmContact", row, identity, 1, { by: "phone-only", rowCreatedAt: date }).phone).toBe(expected);
    expect(maskExportJson({ "(415) 628-3471": "(415) 628-3471" }, identity)).toEqual({ entries: [
      { key: expected === "[redacted]" ? "_redacted_1" : expected, value: expected },
    ] });
  });
});


describe("thread-round provenance and answer regressions", () => {
  it.each(["email", "clerk", "parent", "phone-only"] as const)("restricts transferred rows for %s provenance", by => {
    for (const rowCreatedAt of [undefined, null, new Date(date.getTime() - 1), date]) {
      if (rowCreatedAt == null) {
        expect(() => project("Registration", { firstName: "Bob", organization: "Bob Inc" }, 1,
          { by, parentTransferredAt: date, rowCreatedAt })).toThrow(new Error("EXPORT_PROJECTION_INVALID"));
        continue;
      }
      expect(project("Registration", { firstName: "Bob", organization: "Bob Inc", ...(rowCreatedAt ? { createdAt: rowCreatedAt } : {}) }, 1,
        { by, parentTransferredAt: date, rowCreatedAt })).toMatchObject({ firstName: "[redacted]", organization: "[redacted]" });
    }
    expect(project("Registration", { firstName: "Ada", createdAt: new Date(date.getTime() + 1) }, 1,
      { by, parentTransferredAt: date, rowCreatedAt: new Date(date.getTime() + 1) }).firstName)
      .toBe(by === "phone-only" ? "[redacted]" : "Ada");
  });
  it.each(EXPORT_POLICIES.filter(policy => !Object.values(policy.fields).some(field => field === "email" || field === "email?")))
    ("rejects email provenance without an email field on $model", policy => {
      expect(() => projectExportRow(policy.model, fixture(policy), subject, 1, { by: "email", rowCreatedAt: date })).toThrow("EXPORT_PROJECTION_INVALID");
    });
  it.each(["12345678901234567", "true", "1e999", "null", '"Ada"', '["Ada"]', '{"name":"Ada"}'])
    ("preserves the stored plain answer string %s", value => {
      expect(project("RegistrationAnswer", { value }).value).toBe(value);
      expect(project("RegistrationAnswer", { value }, 1, { by: "phone-only", rowCreatedAt: date }).value).toBe("[redacted]");
    });
  it("masks whitespace-led leaves and keys without stalling", () => {
    const value = " \t".repeat(32_000) + "x";
    const started = performance.now();
    expect(project("SpeakerComm", { body: value }).body).toBe("[redacted]");
    expect(maskExportJson({ [value]: value }, subject)).toEqual({ entries: [{ key: "_redacted_1", value: "[redacted]" }] });
    expect(performance.now() - started).toBeLessThan(500);
  });
});


describe("unsealed scalar field fallback", () => {
  it.each([["Registration", "firstName"], ["CfpSubmission", "bio"], ["CfpSubmission", "talkAbstract"], ["EventReview", "comment"]])
    ("keeps %s deliverable when %s cannot be emitted verbatim", (model, field) => {
      for (const value of ["enc:v1:literal user text", "x".repeat(EXPORT_PROJECTION_LIMITS.text + 1)]) {
        expect(project(model, { [field]: value })).toMatchObject({ id: "row-1", [field]: "[redacted]" });
      }
      expect(project(model, { [field]: "a".repeat(EXPORT_PROJECTION_LIMITS.text) })[field])
        .toBe("a".repeat(EXPORT_PROJECTION_LIMITS.text));
      expect(project(model, { [field]: "x".repeat(EXPORT_PROJECTION_LIMITS.totalText + 1) }))
        .toMatchObject({ id: "row-1", [field]: "[redacted]" });
    });
});


describe("second thread-round regressions", () => {
  it.each(["TermsAcceptance", "SpeakerComm", "CfpSubmission"])("masks oversized scalar prose before charging %s", model => {
    const policy = EXPORT_POLICIES.find(p => p.model === model)!;
    const prose = Object.entries(policy.fields).filter(([, field]) =>
      typeof field === "object" && "kind" in field && field.kind.startsWith("text"));
    const oversized = "x".repeat(EXPORT_PROJECTION_LIMITS.totalText + 1);
    const overrides = Object.fromEntries(prose.map(([name]) => [name, oversized]));
    expect(project(model, overrides)).toMatchObject({ id: "row-1", ...Object.fromEntries(prose.map(([name]) => [name, "[redacted]"])) });
  });
  it("still rejects aggregate overflow from scalar prose that would actually be emitted", () => {
    const policy = EXPORT_POLICIES.find(p => p.model === "CfpSubmission")!;
    const prose = Object.entries(policy.fields).filter(([, field]) =>
      typeof field === "object" && "authored" in field && field.authored !== "other");
    expect(prose.length).toBeGreaterThan(16);
    expect(() => project("CfpSubmission", Object.fromEntries(prose.map(([name]) =>
      [name, "x".repeat(EXPORT_PROJECTION_LIMITS.text)])))).toThrow("EXPORT_PROJECTION_INVALID");
  });
  it.each(["+14156283471", "1234567890123456"])("supports email-less phone-only identity %s and ignores short phones", ownPhone => {
    const policy = EXPORT_POLICIES.find(p => p.model === "CrmContact")!;
    const identity = { emails: [], phones: ["123", ownPhone], clerkUserIds: [] };
    expect(projectExportRow("CrmContact", { ...fixture(policy), phone: ownPhone }, identity, 1, { by: "phone-only", rowCreatedAt: date }))
      .toMatchObject({ id: "row-1", email: "[redacted]", firstName: "[redacted]", phone: ownPhone.replace("+", "") });
    expect(maskExportJson("123", identity)).toBe("[redacted]");
  });
  it("keeps an email-owned export usable with a short phone in its fixed context", () => {
    expect(maskExportJson("ADA@example.com", { ...subject, phones: ["12", ...subject.phones] })).toBe("ada@example.com");
  });
  it.each([["CommPreference", "channel"], ["CommPreference", "category"], ["Invitee", "status"], ["BugReport", "status"]])
    ("masks unknown string-backed vocabulary in %s.%s", (model, field) => {
      for (const value of ["legacy-value bob@example.com", "x".repeat(EXPORT_PROJECTION_LIMITS.totalText + 1)]) {
        expect(project(model, { [field]: value })).toMatchObject({ id: "row-1", [field]: "[redacted]" });
      }
    });
  it.each(["%2b14156283471", "  %2B1 (415) 628-3471"])("canonicalizes the whole encoded-plus identifier %s", value => {
    expect(project("CrmContact", { phone: value }).phone).toBe("14156283471");
    expect(maskExportJson({ [value]: value }, subject)).toEqual({ entries: [{ key: "14156283471", value: "14156283471" }] });
    expect(maskExportJson("%2b41 56 28 34 71", { ...subject, phones: ["4156283471"] })).toBe("[redacted]");
  });
});


describe("stored phone normalization", () => {
  it("uses lookup normalization for a phone column while keeping prose and keys strict", () => {
    const value = "+1 (415) 628-3471 ext. 23";
    const identity = { ...subject, phones: ["+14156283471 ext. 23"] };
    const policy = EXPORT_POLICIES.find(p => p.model === "CrmContact")!;
    expect(projectExportRow("CrmContact", { ...fixture(policy), phone: value }, identity, 1, { by: "phone-only", rowCreatedAt: date }).phone)
      .toBe("1415628347123");
    expect(project("CrmContact", { phone: value }).phone).toBe("[redacted]");
    expect(maskExportJson({ [value]: value }, identity)).toEqual({ entries: [{ key: "_redacted_1", value: "[redacted]" }] });
  });
});


it("enforces the per-string limit on canonical phone identifiers", () => {
  const value = "1".repeat(EXPORT_PROJECTION_LIMITS.text + 1);
  const identity = { ...subject, phones: [value] };
  const policy = EXPORT_POLICIES.find(p => p.model === "CrmContact")!;
  expect(() => projectExportRow("CrmContact", { ...fixture(policy), phone: value }, identity, 1, { by: "phone-only", rowCreatedAt: date }))
    .toThrow("EXPORT_PROJECTION_INVALID");
  expect(() => maskExportJson(value, identity)).toThrow("EXPORT_PROJECTION_INVALID");
});

it("rejects creation timestamps forged independently of the source row", () => {
  expect(() => project("RegistrationAnswer", { value: "old owner" }, 1,
    { by: "parent", parentTransferredAt: date, rowCreatedAt: new Date(date.getTime() + 1) })).toThrow("EXPORT_PROJECTION_INVALID");
});
it.each(["email", "clerk", "parent", "phone-only", "actor", "receipt", "unverified-parent"] as const)(
  "rejects missing provenance creation time on a timestamped row for %s", by => {
    const row = { ...fixture(EXPORT_POLICIES.find(policy => policy.model === "Registration")!), createdAt: date };
    for (const parentTransferredAt of [null, date]) {
      for (const timing of [{}, { rowCreatedAt: undefined }, { rowCreatedAt: null }]) {
        expect(() => projectExportRow("Registration", row, subject, 1, { by, parentTransferredAt, ...timing }))
          .toThrow(new Error("EXPORT_PROJECTION_INVALID"));
      }
    }
  },
);
it.each(["actor", "receipt", "unverified-parent"])("never grants authored prose to %s provenance", by => {
  expect(project("Registration", { firstName: "foreign name" }, 1, { by, rowCreatedAt: date } as ExportProvenance).firstName).toBe("[redacted]");
});


it("documents strict transfer projection and rejection of missing or mismatched creation provenance", () => {
  expect(EXPORT_PROJECTION_KNOWN_LIMITS.join(" ")).toContain("Rows with a createdAt field are rejected if provenance omits its creation time or supplies a different time. Phone-only matches and rows created at or before a parent transfer use the strict allowlist for those fields. Rows without a createdAt field and without provenance creation time also use that strict allowlist after a parent transfer.");
  for (const rowCreatedAt of [undefined, null, new Date(date.getTime() + 1)]) {
    expect(() => project("RegistrationAnswer", { value: "private answer" }, 1,
      { by: "parent", parentTransferredAt: date, rowCreatedAt })).toThrow("EXPORT_PROJECTION_INVALID");
  }
  for (const createdAt of [new Date(date.getTime() - 1), date]) {
    expect(project("RegistrationAnswer", { value: "private answer", createdAt }, 1,
      { by: "parent", parentTransferredAt: date, rowCreatedAt: createdAt }).value).toBe("[redacted]");
  }
  expect(project("RegistrationAnswer", { value: "private answer" }, 1,
    { by: "phone-only", rowCreatedAt: date }).value).toBe("[redacted]");
});
