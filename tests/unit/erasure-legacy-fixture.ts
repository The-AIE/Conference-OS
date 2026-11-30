/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { vi } from "vitest";
import { fields, matches, policies, type Row } from "./erasure-pass-fixture";
type Tables = Record<string, Array<Record<string, unknown>>>;
const names: Record<string, string> = { registration: "registrations", scholarshipApplication: "scholarships", virtualRegistration: "virtuals",
 ticketOrder: "orders", groupSeat: "seats", cfpSubmission: "cfps", speakerComm: "comms", volunteerProfile: "volunteerProfiles",
 volunteerBenefitGrant: "volunteerGrants", volunteerWaiverAcceptance: "volunteerAcceptances", dataSubjectRequest: "requests", auditLog: "audits", domainEvent: "events" };
/** Add catalog reads to the existing transactional double without replacing its failure hooks. */
export function catalogFixture(client: object, tables: Tables, touch: (key: string) => void = () => {}) {
 const db = client as Record<string, Record<string, ReturnType<typeof vi.fn<(...args: never[]) => Promise<unknown>>>>>;
 const rows = (delegate: string): Row[] => {
  if (delegate === "registrationAnswer") return tables.registrations.flatMap(reg => (reg.answers as Row[] ?? []).map(answer => ({ ...answer, registrationId: reg.id })) as Row[]);
  const result = (tables[names[delegate]] ?? []) as Row[];
  const model = policies.find(s => s.delegate === delegate)?.model;
  for (const row of result) {
   if (["scholarshipApplication", "virtualRegistration"].includes(delegate) && !("registrationId" in row)) row.registrationId = null;
   if (delegate === "speakerComm" && !("cfpSubmissionId" in row)) row.cfpSubmissionId = null;
   if (model && fields[model]) for (const names of Object.values(fields[model])) for (const field of names.split(" ")) if (!(field in row)) row[field] = null;
   if (delegate === "volunteerProfile") row.waiverAcceptances = tables.volunteerAcceptances.filter(a => a.profileId === row.id).map(a => ({ id: a.id }));
  }
  return result;
 };
 for (const delegate of [...policies.map(s => s.delegate), "volunteerWaiverAcceptance", "dataSubjectRequest"]) {
  const target = db[delegate] ??= {};
  rows(delegate);
  const original = target.findMany;
  target.findMany = vi.fn(async (args: { where?: Record<string, unknown>; take?: number; cursor?: { id: string }; skip?: number } = {}) => {
   const { where } = args;
   const generic = !original || where?.id || (Array.isArray(where?.OR) && where.OR.some(part => "id" in part || "registrationId" in part || "cfpSubmissionId" in part)) || ["auditLog", "domainEvent", "registrationAnswer", "volunteerBenefitGrant", "dataSubjectRequest"].includes(delegate);
   if (!generic) return original(args as never);
   const selected = rows(delegate).filter(row => matches(row, where));
   const start = args.cursor ? selected.findIndex(row => row.id === args.cursor!.id) + (args.skip ?? 0) : 0;
   return structuredClone(selected.slice(start, start + (args.take ?? selected.length)));
  });
  for (const method of ["update", "updateMany", "create"] as const) if (!target[method]) target[method] = vi.fn(async (args: { where?: object; data: object }) => {
   touch(`${delegate}.${method}`);
   const selected = rows(delegate).filter(row => matches(row, args.where));
   if (method === "create") { const row = { id: `${delegate}${rows(delegate).length}`, createdAt: new Date(), ...args.data }; tables[names[delegate]].push(row); return row; }
   selected.forEach(row => Object.assign(row, args.data));
   return method === "update" ? selected[0] : { count: selected.length };
  });
 }
 (client as Record<string, unknown>).$queryRaw = vi.fn(async (query: { sql: string; values: unknown[] }) => {
  const model = /FROM "([^"]+)"/.exec(query.sql)?.[1];
  const delegate = model === "DataSubjectRequest" ? "dataSubjectRequest" : policies.find(s => s.model === model)!.delegate;
  const column = /(?:lower|regexp_replace)\("([^"]+)"/.exec(query.sql)?.[1] ?? "";
  return rows(delegate).filter(row => {
   if (query.sql.includes(" @> ")) return String(row.action ?? row.name).startsWith("data_subject.") && JSON.stringify(row).includes(String(query.values[0]));
   const value = String(row[column] ?? "").toLowerCase(), candidates = query.values[0];
   return typeof candidates === "string" ? value >= candidates && value < String(query.values[1]) : (candidates as string[]).includes(query.sql.includes("regexp_replace") ? value.replace(/[^0-9]/g, "") : value);
  }).map(row => ({ id: row.id }));
 });
}
