/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from "@prisma/client";
import { expect } from "vitest";
import { anonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { PRIMARY_MODELS } from "@/lib/data-subject-rights/primary-models";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import type { DataSubjectTransactionalDb } from "@/lib/data-subject-rights/subject";
export const email = "ada@example.test", foreign = "bob@example.test";
export type Row = Record<string, unknown> & { id: string };
export const policies = [...PRIMARY_MODELS, ...COVERAGE_MODELS];
// Independent field oracle: no expected write is derived from the production policy.
export const fields: Record<string, Record<string, string>> = {
 Registration: { name: "firstName lastName", alias: "email", null: "phone emailVerifyTokenHash emailVerifyExpiresAt phoneVerifyCodeHash phoneVerifyExpiresAt transferTokenHash transferTokenExpiresAt" },
 RegistrationAnswer: { text: "value" },
 ScholarshipApplication: { name: "firstName lastName", alias: "email", null: "phone organization linkedinUrl xHandle referredBy categoryDetail", text: "careerSituation whyAttending" },
 VirtualRegistration: { name: "firstName lastName", row: "email", null: "organization" },
 TicketOrder: { name: "purchaserFirstName purchaserLastName billingCompany billingContactName", alias: "purchaserEmail billingEmail", text: "billingAddress", null: "taxId" },
 GroupSeat: { alias: "inviteEmail" },
 CfpSubmission: { name: "firstName lastName", alias: "email", text: "bio", null: "photoUrl organization jobTitle linkedinUrl xHandle youtubeUrl websiteUrl speakerNotes coPresentersJson travelDetails avNeeds shirtSize" },
 SpeakerComm: { name: "recipientName", alias: "recipientEmail", text: "body subject" },
 VolunteerProfile: { name: "name", row: "email emailNormalized", null: "phone statusUpdatedAt statusUpdatedById", empty: "interests", blank: "availability skills otherHelp internalNotes", withdrawn: "status" },
 VolunteerBenefitGrant: { text: "labelSnapshot conditionsSnapshot" },
 GroupOrder: { name: "purchaserFirstName purchaserLastName", alias: "purchaserEmail", token: "accessToken" },
 SpeakerApplicant: { row: "emailNorm", name: "firstName lastName", null: "organization jobTitle linkedinUrl clerkUserId", text: "notes" },
 SupportChat: { alias: "visitorEmail", name: "visitorName" },
 NewsletterSubscriber: { row: "email" },
 BroadcastRecipient: { name: "name", row: "email", null: "phone" },
 VolunteerSignup: { name: "name", row: "email", null: "phone clerkUserId", text: "notes" },
 SessionSignup: { name: "name", alias: "email", null: "clerkUserId" },
 SponsorCompTicket: { alias: "claimedByEmail", null: "assigneeEmail assigneeName lastSentAt" },
 CfpReviewer: { row: "email", name: "name", null: "clerkUserId inviteTokenJti inviteTokenExpiresAt inviteTokenUsedAt" },
 EulaAcceptance: { alias: "acceptedByEmail", null: "ipAddress" },
 BugReport: { row: "reporterEmail", name: "reporterName", null: "reporterClerkId pageUrl screenshotUrl", json: "pageContext" },
 AttendeeConsent: { alias: "attendeeEmail", null: "clerkUserId sourceIp" },
 CommPreference: { row: "email", null: "phone clerkUserId" },
 Invitee: { row: "email", name: "name" },
 CrmContact: { name: "firstName lastName", row: "email", null: "phone companyName jobTitle", empty: "tags roleHints" },
 CrmContactEnrichment: { null: "companyName jobTitle linkedInUrl companySize industry", json: "raw" },
 CrmContactLink: {},
 PushSubscription: { row: "email", null: "clerkUserId userAgent", token: "endpoint", text: "p256dh auth" },
 EventMember: { row: "email", null: "userId" },
 CeProgramRole: { row: "email", name: "name", null: "clerkUserId" },
 SupportCase: { alias: "fromEmail", name: "fromName", text: "csatComment", token: "csatToken" },
 SupportCaseParticipant: { row: "email", name: "name" },
 MediaRegistration: { name: "firstName lastName", alias: "email", text: "outlet roleTitle coverageIntent datesAttending reviewNotes", null: "portfolioUrl", token: "accessToken" },
 Lead: { name: "firstName lastName", alias: "email", null: "companyName jobTitle" },
 CommunityPartnerOrganizer: { name: "name", row: "email", null: "inviteId deliveryState deliveryClaimedAt" },
 OrgPartnerContact: { name: "name", alias: "email" },
 PartnerOnboardingInvite: { row: "email", null: "clerkUserId" },
 DirectoryProfile: { text: "bio", empty: "interests", null: "photoUrl xHandle linkedinUrl websiteUrl githubUrl" },
 DirectoryConnectToken: { token: "token", off: "active" },
 UserProfile: { null: "city state workplace jobTitle xHandle linkedinUrl githubUrl youtubeUrl websiteUrl avatarUrl", text: "bio" },
 CeParticipantProfile: { null: "profession jurisdiction", json: "licenseIdsJson" },
 TermsAcceptance: { null: "ip userAgent" },
 SessionReview: { text: "comment", name: "attendeeName", null: "clerkUserId" },
 EventReview: { text: "comment", name: "attendeeName", null: "clerkUserId" },
 DirectoryConnection: {}, MessageBlock: {},
 Session: { null: "speakerName speakerTitle speakerCompany speakerBio speakerPhoto speakerXHandle speakerLinkedin speakerClerkUserId" },
 SessionSpeaker: { name: "name", null: "title company imageUrl linkedinUrl bio clerkUserId" },
 UserBadge: { token: "clerkUserId" },
 KarmaLedgerEntry: { token: "clerkUserId", json: "metadata" },
 McpOAuthAuthorizationCode: { token: "clerkUserId codeHash codeChallenge" },
 AuditLog: { json: "diff", null: "ip", actor: "actorId" },
 DomainEvent: { json: "payload", actor: "actorId" },
 Event: {}, Organization: {}, QueueRoutingRule: {},
};
export function fixture(model: string, neighbour = false) {
 const spec = policies.find(s => s.model === model)!;
 const id = neighbour ? "neighbor" : "subject", address = neighbour ? foreign : email;
 const row: Row = { id, eventId: "event", createdAt: new Date(0), retained: { amount: 123, identity: foreign } };
 const terminal: Record<string, unknown> = {};
 for (const [op, names] of Object.entries(fields[model])) for (const field of names.split(" ")) {
  row[field] = op === "empty" ? ["keep"] : op === "off" ? true : op === "json" ? { [address]: address, foreign } : ["alias", "row"].includes(op) ? address : "private";
  terminal[field] = ({ name: "Redacted", text: "[redacted]", actor: "[redacted]", null: null, blank: "", withdrawn: "WITHDRAWN", empty: [], off: false,
   alias: anonymizeEmail(email), row: volunteerErasedAlias(email, id), token: expect.stringMatching(/^erased\.[a-f0-9]{64}$/), json: { [anonymizeEmail(email)]: anonymizeEmail(email), foreign } } as Record<string, unknown>)[op];
 }
 // Seed email selectors after placeholders. Even fields erased to null (e.g. assigneeEmail) start with the row's address.
 for (const field of spec.email ?? []) row[field] = address;
 for (const field of spec.phone ?? []) row[field] = neighbour ? "5559998888" : "5551234567";
 for (const [field, anchor] of spec.id ?? []) row[field] = anchor === "clerk" ? neighbour ? "user_Bob" : "user_Ada" : neighbour ? "neighbor" : "subject";
 if (spec.actor) { row.actorId = neighbour ? "user_Bob" : "user_Ada"; row.action = "ordinary"; row.name = "ordinary"; }
 if (model === "VolunteerProfile") row.waiverAcceptances = [];
 return { row, terminal };
}
// `Set#has` and `Array#includes` share SameValueZero equality.
const inSets = new WeakMap<unknown[], Set<unknown>>();
function inSet(values: unknown[]): Set<unknown> {
 let set = inSets.get(values);
 if (!set) inSets.set(values, set = new Set(values));
 return set;
}
export function matches(row: Row, where: unknown): boolean {
 if (!where) return true;
 return Object.entries(where as Record<string, unknown>).every(([key, value]) => {
  if (key === "OR") return (value as unknown[]).some(v => matches(row, v));
  if (key === "AND") return (value as unknown[]).every(v => matches(row, v));
  if (value && typeof value === "object" && !(value instanceof Date)) {
   const v = value as Record<string, unknown>, actual = row[key];
   if ("in" in v) return inSet(v.in as unknown[]).has(actual);
   if ("equals" in v) return v.mode === "insensitive" ? String(actual).toLowerCase() === String(v.equals).toLowerCase() : actual === v.equals;
   if ("startsWith" in v) return String(actual).toLowerCase().startsWith(String(v.startsWith).toLowerCase());
  }
  return row[key] instanceof Date && value instanceof Date ? row[key].getTime() === value.getTime() : row[key] === value;
 });
}
// Narrows by the top-level `id` predicate before `matches` re-checks every key,
// so 5,000-row budget fixtures do not run the full matcher per row per write.
function candidates(rows: Row[], where: unknown): Row[] {
 const id = (where as { id?: unknown } | undefined)?.id;
 if (typeof id === "string") return rows.filter(row => row.id === id);
 if (id && typeof id === "object" && Array.isArray((id as { in?: unknown }).in)) {
  const ids = inSet((id as { in: unknown[] }).in);
  return rows.filter(row => ids.has(row.id));
 }
 return rows;
}
export function database(seed: Record<string, Row[]> = {}) {
 let tables: Record<string, Row[]> = Object.fromEntries([...policies.map(s => s.delegate), "dataSubjectRequest", "volunteerWaiverAcceptance"].map(d => [d, structuredClone(seed[d] ?? [])]));
 const calls: { delegate: string; method: string; args: Record<string, unknown>; transaction: boolean }[] = [];
 let scopedCall = false;
 let inTransaction = false, isolation = "", attempts = 0;
 const control = { failWrite: "", failMethod: "", conflicts: 0, onAttempt: (_attempt: number) => {}, afterCommit: (_isolation: string) => {}, badCount: false };
 const db: Record<string, unknown> = {};
 for (const name of Object.keys(tables)) db[name] = Object.fromEntries(["findMany", "findUnique", "updateMany", "update", "create"].map(method => [method, async (args: Record<string, unknown>) => {
  if (inTransaction && !scopedCall) throw new Error("root client inside transaction");
  calls.push({ delegate: name, method, args, transaction: inTransaction });
  const rows = candidates(tables[name], args.where).filter(row => matches(row, args.where));
  if (method === "findMany") {
   const start = args.cursor ? rows.findIndex(r => r.id === (args.cursor as Row).id) + Number(args.skip ?? 0) : 0;
   return structuredClone(rows.slice(start, start + Number(args.take ?? rows.length)));
  }
  if (method === "findUnique") return structuredClone(rows[0] ?? null);
  if (control.failWrite === name && (!control.failMethod || control.failMethod === method)) throw new Error("injected write failure");
  if (method === "create") { const row = { id: `receipt${tables[name].length}`, createdAt: new Date(), updatedAt: new Date(), resultUrl: null, ...args.data as object }; tables[name].push(row); return structuredClone(row); }
  for (const row of rows) { if ("updatedAt" in row) row.updatedAt = new Date(); Object.assign(row, structuredClone(args.data)); }
  if (method === "update") { if (!rows[0]) throw Object.assign(new Error("missing"), { code: "P2025" }); return structuredClone(rows[0]); }
  return { count: control.badCount ? 0 : rows.length };
 }]));
 db.$queryRaw = async (query: { sql: string; values: unknown[] }) => {
  if (inTransaction && !scopedCall) throw new Error("root client inside transaction");
  if (inTransaction && isolation !== "RepeatableRead") throw new Error("identity discovery in transaction");
  const model = /FROM "([^"]+)"/.exec(query.sql)?.[1];
  const name = model === "DataSubjectRequest" ? "dataSubjectRequest" : policies.find(s => s.model === model)!.delegate;
  const column = /(?:lower|regexp_replace)\("([^"]+)"/.exec(query.sql)?.[1] ?? "";
  const values = query.values[0];
  return tables[name].filter(row => {
   if (query.sql.includes(" @> ")) return String(row.action ?? row.name).startsWith("data_subject.") && JSON.stringify(row).toLowerCase().includes(String(values));
   const value = String(row[column] ?? "");
   if (typeof values === "string") return value.toLowerCase() >= values && value.toLowerCase() < String(query.values[1]);
   return (values as string[]).includes(query.sql.includes("regexp_replace") ? value.replace(/[^0-9]/g, "") : value.toLowerCase());
  }).map(row => ({ id: row.id }));
 };
 db.$transaction = async (run: (tx: unknown) => Promise<unknown>, options: unknown) => {
  isolation = (options as { isolationLevel: string }).isolationLevel;
  expect(["Serializable", "RepeatableRead"]).toContain(isolation);
  expect(options).toMatchObject({ timeout: 60000, maxWait: 10000 });
  control.onAttempt(++attempts);
  const before = structuredClone(tables); inTransaction = true;
  const scoped = (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => { scopedCall = true; try { return fn(...args); } finally { scopedCall = false; } };
  const tx = Object.fromEntries(Object.entries(db).filter(([name]) => name !== "$transaction").map(([name, delegate]) => [name,
   typeof delegate === "function" ? scoped(delegate as (...args: unknown[]) => unknown) : Object.fromEntries(Object.entries(delegate as object).map(([method, fn]) => [method, scoped(fn)]))]));
  try { const result = await run(tx); if (attempts <= control.conflicts) throw new Prisma.PrismaClientKnownRequestError("conflict", { code: "P2034", clientVersion: "test" }); control.afterCommit(isolation); return result; }
  catch (error) { tables = before; throw error; } finally { inTransaction = false; }
 };
 return { db: db as unknown as DataSubjectTransactionalDb & { $queryRaw: (...args: unknown[]) => Promise<unknown> }, calls, control, rows: (name: string) => tables[name], attempts: () => attempts };
}
