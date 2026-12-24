/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from "node:crypto";
import { sealJsonField, FIELD_AAD } from "@/lib/field-encryption";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectSubjectExport } from "@/lib/data-subject-rights/export-read";
import * as projection from "@/lib/data-subject-rights/export-projection";
import { subjectEmailLookupValues, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { EXPORT_POLICIES } from "@/lib/data-subject-rights/export-fields";
import { exportDatabase, exportRow, specs, email, foreign, date } from "../helpers/data-subject-export-db";
const provider = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock("@/lib/identity/provider", () => ({ findUserIdsWithVerifiedEmail: provider.find }));
beforeEach(() => { vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32)); provider.find.mockReset().mockResolvedValue(["user_Ada"]); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function setup(model?: string) {
  const selected = new Set([model]);
  const parents: Record<string, string> = { registration: "Registration", cfp: "CfpSubmission", volunteer: "VolunteerProfile", contact: "CrmContact" };
  for (const [, anchor] of specs.find(s => s.model === model)?.id ?? []) selected.add(parents[anchor]);
  return exportDatabase(Object.fromEntries(specs.map(s => [s.delegate, !model || selected.has(s.model) ? [exportRow(s.model), exportRow(s.model, true)] : []])));
}
it.each(EXPORT_POLICIES.map(p => p.model))("collects %s with exact fields, no neighbour, and unchanged storage", async model => {
  const state = setup(model), before = structuredClone(state.tables);
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(Object.keys(result.models).sort()).toEqual(EXPORT_POLICIES.map(p => p.model).sort());
  expect(result.models[model]).toHaveLength(1);
  expect(Object.keys(result.models[model][0]).sort()).toEqual([...EXPORT_POLICIES.find(p => p.model === model)!.exportFields].sort());
  expect(JSON.stringify(result)).not.toContain("never-export");
  expect(JSON.stringify(result)).not.toContain(foreign);
  expect(JSON.stringify(result)).not.toContain("Bob Brown");
  expect(state.tables).toEqual(before);
});
it("uses one bounded RepeatableRead snapshot and emits all 52 sections", async () => {
  const state = setup(), result = await collectSubjectExport(state.db, { subjectEmail: email });
  // The 52 established sections and #881 share the same bounded snapshot.
  const { CommunityPartnerOrganizer, ...established } = result.models;
  expect(Object.values(established).map(rows => rows.length)).toEqual(Array(52).fill(1));
  expect(CommunityPartnerOrganizer).toHaveLength(1);
  expect(Object.keys(result.models)).toHaveLength(53);
  expect(result.rowCount).toBe(53);
  expect(state.control.options).toEqual({ isolationLevel: "RepeatableRead", timeout: 60000, maxWait: 10000 });
  expect(state.control.transactions).toBe(1);
});
it("never follows a registration's foreign account to CFP or account-only rows", async () => {
  const state = setup("Registration"); provider.find.mockResolvedValue([]);
  state.tables.registration[0].clerkUserId = "user_Bob";
  state.tables.cfpSubmission = [exportRow("CfpSubmission", true)];
  state.tables.userProfile = [exportRow("UserProfile", true)];
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.Registration).toHaveLength(1);
  expect(result.models.CfpSubmission).toEqual([]);
  expect(result.models.UserProfile).toEqual([]);
});
it.each(["provenance", "clerkIds", "verifiedClerkIds", "registrationIds", "models"])("refuses caller-supplied %s before discovery", async key => {
  const state = setup();
  await expect(collectSubjectExport(state.db, { subjectEmail: email, [key]: { by: "email" } })).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
  expect(state.control.transactions).toBe(0);
});
it.each(["Registration", "ScholarshipApplication"])("excludes phone-only %s rows", async model => {
  const state = setup(model), delegate = specs.find(s => s.model === model)!.delegate;
  provider.find.mockResolvedValue([]); state.tables[delegate][0].email = foreign;
  const result = await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: ["4156283471"] });
  expect(result.models[model]).toEqual([]);
});
it("a phone-only parent cannot authorize verbatim answers", async () => {
  const state = setup("RegistrationAnswer"); provider.find.mockResolvedValue([]);
  state.tables.registration[0].email = foreign;
  state.tables.registrationAnswer[0].value = "previous owner's answer";
  const result = await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: ["4156283471"] });
  expect(result.models.Registration).toEqual([]);
  expect(result.models.RegistrationAnswer).toEqual([]);
});
it.each(specs.filter(spec => spec.phone?.length).map(spec => spec.model))("never exports a shared-phone %s neighbour or its dependents", async model => {
  const state = setup(model), spec = specs.find(candidate => candidate.model === model)!;
  const neighbour = state.tables[spec.delegate][1];
  for (const field of spec.phone ?? []) neighbour[field] = state.tables[spec.delegate][0][field];
  // Include all foreign dependents so a phone-only root cannot silently become an anchor.
  for (const candidate of specs.filter(candidate => candidate.ownedVia && candidate.model !== model)) {
    state.tables[candidate.delegate] = [exportRow(candidate.model, true)];
  }
  const before = structuredClone(state.tables);
  const result = await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: ["4156283471"] });
  expect(result.rowCount).toBe(spec.ownedVia?.includes("registrationId") ? 2 : 1);
  expect(result.models[model]).toHaveLength(1);
  for (const candidate of specs.filter(candidate => candidate.ownedVia && candidate.model !== model)) expect(result.models[candidate.model]).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(foreign);
  expect(JSON.stringify(result)).not.toContain("Bob Brown");
  expect(state.tables).toEqual(before);
});
it.each(["email", "clerk", "parent"])("derives %s provenance from the matching selector", async by => {
  const spy = vi.spyOn(projection, "projectExportRow");
  const model = by === "parent" ? "RegistrationAnswer" : "Registration", state = setup(model);
  if (by === "email") provider.find.mockResolvedValue([]);
  if (by === "clerk") state.tables.registration[0].email = foreign;
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models[model]).toHaveLength(1);
  expect(spy.mock.calls.find(args => args[0] === model)?.[4].by).toBe(by);
});
it.each([-1, 0, 1])("checks real child creation time against transfer offset %s", async offset => {
  const state = setup("RegistrationAnswer");
  state.tables.registration[0].transferredAt = date;
  state.tables.registrationAnswer[0].createdAt = new Date(date.getTime() + offset);
  state.tables.registrationAnswer[0].value = "answer text";
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.RegistrationAnswer[0].value).toBe(offset > 0 ? "answer text" : "[redacted]");
});
it.each([-1, 0, 1])("inherits registration transfer restrictions through copied CRM ownership at offset %s", async offset => {
  const state = exportDatabase({ registration: [exportRow("Registration")], crmContact: [exportRow("CrmContact")],
    crmContactLink: [{ ...exportRow("CrmContactLink"), subjectId: "subject" }], crmContactEnrichment: [exportRow("CrmContactEnrichment")] });
  state.tables.registration[0].email = foreign;
  state.tables.registration[0].transferredAt = date;
  state.tables.crmContact[0].email = foreign;
  for (const delegate of ["crmContact", "crmContactEnrichment"]) {
    state.tables[delegate][0].createdAt = new Date(date.getTime() + offset);
    state.tables[delegate][0].jobTitle = "Private job title";
  }
  const before = structuredClone(state.tables);
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  for (const model of ["CrmContact", "CrmContactEnrichment"]) {
    expect(result.models[model]).toHaveLength(1);
    expect(result.models[model][0].jobTitle).toBe(offset > 0 ? "Private job title" : "[redacted]");
  }
  expect(state.tables).toEqual(before);
});
it("empty and coverage-only subjects need no registration", async () => {
  provider.find.mockResolvedValue([]);
  const state = exportDatabase();
  expect((await collectSubjectExport(state.db, { subjectEmail: email })).rowCount).toBe(0);
  state.tables.newsletterSubscriber.push(exportRow("NewsletterSubscriber"));
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.Registration).toEqual([]);
  expect(result.models.NewsletterSubscriber).toHaveLength(1);
  expect(result.rowCount).toBe(1);
});
it("deduplicates email/account hits, pages over 100 rows, and assigns stable handles", async () => {
  const rows = Array.from({ length: 205 }, (_, i) => ({ ...exportRow("Registration"), id: `r${String(204 - i).padStart(3, "0")}`, firstName: `Name ${204 - i}` }));
  const state = exportDatabase({ registration: rows });
  const first = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(first.models.Registration).toHaveLength(205);
  expect(first.models.Registration[0]).toMatchObject({ id: "row-1", firstName: "Name 0" });
  expect(first.models.Registration[204]).toMatchObject({ id: "row-205", firstName: "Name 204" });
  expect(await collectSubjectExport(state.db, { subjectEmail: email })).toEqual(first);
  const batches = state.calls.filter(c => c.args.where && Object.keys(c.args.where as object).join() === "id");
  expect(batches.every(c => ((c.args.where as { id: { in: string[] } }).id.in.length <= 100))).toBe(true);
});
it("phone-only CRM hits do not acquire enrichment or link ownership", async () => {
  const state = setup("CrmContactEnrichment");
  state.tables.crmContact[0].email = foreign;
  state.tables.crmContactLink = [exportRow("CrmContactLink")];
  const result = await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: ["4156283471"] });
  expect(result.models.CrmContact).toEqual([]);
  expect(result.models.CrmContactEnrichment).toEqual([]);
  expect(result.models.CrmContactLink).toEqual([]);
});
it.each(["missing", "extra", "duplicate", "owner", "parent", "contact"])("rejects %s hydration without returning partial data", async attack => {
  const state = setup(attack === "contact" ? "CrmContactLink" : "RegistrationAnswer"), before = structuredClone(state.tables);
  const target = attack === "contact" ? "crmContactLink" : attack === "owner" ? "registration" : "registrationAnswer";
  const delegate = state.tx[target] as { findMany: (args: Record<string, unknown>) => Promise<Record<string, unknown>[]> };
  const original = delegate.findMany;
  delegate.findMany = async args => {
    const rows = await original(args);
    if (Object.keys(args.where as object).join() !== "id") return rows;
    if (attack === "missing") return [];
    if (attack === "extra") return [...rows, { ...rows[0], id: "foreign-extra" }];
    if (attack === "duplicate") return [...rows, rows[0]];
    if (attack === "owner") return rows.map(row => ({ ...row, email: foreign, clerkUserId: "user_Bob", phone: "2025550198" }));
    if (attack === "parent") return rows.map(row => ({ ...row, registrationId: "foreign-parent" }));
    return rows.map(row => ({ ...row, contactId: "foreign-contact" }));
  };
  await expect(collectSubjectExport(state.db, { subjectEmail: email })).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
  expect(state.tables).toEqual(before);
});
it.each(["delegate", "raw", "provider", "ambiguous", "key", "input", "limit"])("fails closed on %s with a fixed complete error", async failure => {
  const state = setup();
  if (failure === "delegate") delete state.tx.registration;
  if (failure === "raw") delete state.tx.$queryRaw;
  if (failure === "provider") provider.find.mockRejectedValue(new Error(`${foreign} private tenant`));
  if (failure === "ambiguous") provider.find.mockResolvedValue(["user_Ada", "user_Bob"]);
  if (failure === "key") vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "");
  if (failure === "limit") state.tables.newsletterSubscriber = Array.from({ length: 5001 }, (_, i) => ({ ...exportRow("NewsletterSubscriber"), id: String(i).padStart(5, "0") }));
  const before = structuredClone(state.tables);
  await expect(collectSubjectExport(state.db, { subjectEmail: failure === "input" ? "invalid" : email })).rejects.toThrow(failure === "limit" ? /^EXPORT_ROW_LIMIT_EXCEEDED$/ : /^EXPORT_COLLECTION_FAILED$/);
  expect(state.tables).toEqual(before);
});
it("waiver evidence is excluded but does not prevent read-only volunteer export", async () => {
  const state = setup("VolunteerBenefitGrant");
  state.tables.volunteerProfile[0].waiverAcceptances = [{ id: "signed-waiver" }];
  state.tables.volunteerWaiverAcceptance = [{ id: "signed-waiver", textSnapshot: foreign }];
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.VolunteerProfile).toHaveLength(1);
  expect(result.models.VolunteerBenefitGrant).toHaveLength(1);
  expect(result.models).not.toHaveProperty("VolunteerWaiverAcceptance");
});
it("derives provenance from the matched selector even when a row contains forged proof", async () => {
  provider.find.mockResolvedValue([]);
  const state = setup("Registration");
  Object.assign(state.tables.registration[0], { email: foreign, provenance: { by: "email" }, by: "clerk" });
  expect((await collectSubjectExport(state.db, { subjectEmail: email, verifiedPhones: ["4156283471"] })).models.Registration).toEqual([]);
});
it.each(["AuditLog", "DomainEvent", "BugReport"])("masks JSON keys and values in %s", async model => {
  const state = setup(model), spec = specs.find(s => s.model === model)!;
  const field = model === "AuditLog" ? "diff" : model === "DomainEvent" ? "payload" : "pageContext";
  state.tables[spec.delegate][0][field] = { recipients: { [foreign]: "sent", "Bob Brown": "2025550198" }, [email.toUpperCase()]: email, [email]: email };
  const result = (await collectSubjectExport(state.db, { subjectEmail: email })).models[model][0][field];
  expect(result).toEqual({ entries: [
    { key: "_redacted_1", value: { entries: [{ key: "_redacted_1", value: "[redacted]" }, { key: "_redacted_2", value: "[redacted]" }] } },
    { key: email, value: email }, { key: email, value: email },
  ] });
});
it.each(["AuditLog", "DomainEvent"])("uses actor ownership and exact legacy-receipt filtering for %s", async model => {
  const spec = specs.find(s => s.model === model)!, field = model === "AuditLog" ? "diff" : "payload", action = model === "AuditLog" ? "action" : "name";
  const row = exportRow(model), state = exportDatabase({ [spec.delegate]: [
    { ...row, id: "actor" },
    { ...row, id: "entity-only", actorId: "user_Bob", entityId: "user_Ada" },
    { ...row, id: "receipt", actorId: "operator", [action]: "data_subject.export", [field]: { subjectEmail: email } },
    { ...row, id: "coarse", actorId: "operator", [action]: "data_subject.export", [field]: { subjectEmail: `prefix-${email}` } },
  ] });
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models[model]).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("operator");
});
it("rejects repeated discovery pages rather than looping", async () => {
  const state = exportDatabase({ registration: Array.from({ length: 100 }, (_, i) => ({ ...exportRow("Registration"), id: `r${i}` })) });
  const delegate = state.tx.registration as { findMany: (args: Record<string, unknown>) => Promise<unknown[]> };
  const original = delegate.findMany;
  delegate.findMany = args => original({ ...args, cursor: undefined, skip: undefined });
  await expect(collectSubjectExport(state.db, { subjectEmail: email })).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
});
it("applies a parent transfer restriction even when a review matches a verified account", async () => {
  const state = setup("SessionReview");
  state.tables.registration[0].transferredAt = date;
  state.tables.sessionReview[0].comment = "previous owner's prose";
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.SessionReview[0].comment).toBe("[redacted]");
});
it("does not let a shared case or a registration select foreign invitations and virtual rows", async () => {
  const state = setup("Registration");
  state.tables.supportCaseParticipant = [exportRow("SupportCaseParticipant"), { ...exportRow("SupportCaseParticipant", true), caseId: "same-case" }];
  state.tables.virtualRegistration = [{ ...exportRow("VirtualRegistration", true), registrationId: "subject" }];
  state.tables.groupSeat = [{ ...exportRow("GroupSeat", true), registrationId: "subject" }];
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.SupportCaseParticipant).toHaveLength(1);
  expect(result.models.VirtualRegistration).toEqual([]);
  expect(result.models.GroupSeat).toEqual([]);
});
it("retains subject-authored JSON as declared, including third-party details", async () => {
  const state = setup("RegistrationAnswer");
  state.tables.registrationAnswer[0].value = { [foreign]: "the subject typed Bob Brown" };
  expect((await collectSubjectExport(state.db, { subjectEmail: email })).models.RegistrationAnswer[0].value)
    .toEqual({ [foreign]: "the subject typed Bob Brown" });
});
it("rejects caller provenance accessors without executing them", async () => {
  const state = setup(); let reads = 0;
  const input = Object.defineProperty({ subjectEmail: email }, "provenance", { enumerable: true, get() { reads++; return { by: "email" }; } });
  await expect(collectSubjectExport(state.db, input)).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
  expect(reads).toBe(0);
});

it("opens encrypted answers only after ownership checks and rejects decryption failures", async () => {
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  const state = setup("RegistrationAnswer");
  state.tables.registrationAnswer[0].value = sealJsonField(["Ada's answer"], FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE);
  const before = structuredClone(state.tables);
  expect((await collectSubjectExport(state.db, { subjectEmail: email })).models.RegistrationAnswer[0].value).toEqual(["Ada's answer"]);
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  await expect(collectSubjectExport(state.db, { subjectEmail: email })).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
  expect(state.tables).toEqual(before);
});
it("rejects ids repeated across nonadjacent full pages", async () => {
  const state = exportDatabase({ registration: [exportRow("Registration")] });
  const delegate = state.tx.registration as { findMany: (args: Record<string, unknown>) => Promise<unknown[]> };
  let pages = 0;
  delegate.findMany = async () => {
    if (++pages > 3) throw new Error("fixture stopped a nonadvancing scan");
    return Array.from({ length: 100 }, (_, i) => ({ ...exportRow("Registration"), id: `r${pages === 2 ? 100 + i : i}` }));
  };
  await expect(collectSubjectExport(state.db, { subjectEmail: email })).rejects.toThrow(/^EXPORT_COLLECTION_FAILED$/);
  expect(pages).toBe(3);
});
it.each(["actor", "receipt", "unverified-parent"])("derives explicit %s provenance instead of claiming a phone match", async by => {
  const spy = vi.spyOn(projection, "projectExportRow");
  const model = by === "unverified-parent" ? "SessionReview" : "AuditLog";
  const row = exportRow(model);
  if (by === "receipt") Object.assign(row, { actorId: "operator", action: "data_subject.export", diff: { subjectEmail: email } });
  const delegate = specs.find(spec => spec.model === model)!.delegate;
  const state = exportDatabase({ [delegate]: [row] });
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models[model]).toHaveLength(1);
  expect(spy.mock.calls.find(args => args[0] === model)?.[4].by).toBe(by);
  if (by === "unverified-parent") expect(result.models[model][0].comment).toBe("[redacted]");
});
it("keeps legacy/keyed aliases and per-row volunteer aliases within the fixed lookup set", async () => {
  provider.find.mockResolvedValue([]);
  for (const alias of subjectEmailLookupValues(email)) {
    const state = exportDatabase({ registration: [{ ...exportRow("Registration"), email: alias, clerkUserId: null }] });
    expect((await collectSubjectExport(state.db, { subjectEmail: email })).models.Registration).toHaveLength(1);
  }
  const alias = volunteerErasedAlias(email, "subject");
  const state = exportDatabase({ volunteerProfile: [{ ...exportRow("VolunteerProfile"), email: alias, emailNormalized: alias }] });
  expect((await collectSubjectExport(state.db, { subjectEmail: email })).models.VolunteerProfile).toHaveLength(1);
});

it.each(["VirtualRegistration", "ScholarshipApplication", "SessionSignup", "MediaRegistration"])("exports directly owned %s identity without a registration link", async model => {
  const state = setup(model), delegate = specs.find(s => s.model === model)!.delegate;
  state.tables.registration = [];
  state.tables[delegate][0].registrationId = null;
  const field = model === "SessionSignup" ? "name" : "firstName";
  expect((await collectSubjectExport(state.db, { subjectEmail: email })).models[model][0][field]).toBe(state.tables[delegate][0][field]);
});

it("exports a directly owned CRM contact created before its registration transfer", async () => {
  const state = setup("CrmContact");
  state.tables.registration = [{ ...exportRow("Registration"), transferredAt: date }];
  state.tables.crmContact[0].createdAt = new Date(date.getTime() - 1000);
  state.tables.crmContactLink = [{ ...exportRow("CrmContactLink"), contactId: state.tables.crmContact[0].id, subjectKind: "REGISTRATION", subjectId: "subject" }];
  const result = await collectSubjectExport(state.db, { subjectEmail: email });
  expect(result.models.CrmContact[0].firstName).toBe(state.tables.crmContact[0].firstName);
});
