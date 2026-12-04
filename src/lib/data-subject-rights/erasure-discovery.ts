/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readAll } from "./paged-scan";
import { isDeepStrictEqual } from "node:util";
import { discoverLedgerIds, subjectLedgerKey } from "./alias";
import { coverageRowMatches, contactOwnsDependents, harvestSubjectCoverage, subjectCoverageContext, type CoverageContext } from "./coverage";
import { COVERAGE_MODELS } from "./coverage-models";
import { PRIMARY_MODELS } from "./primary-models";
import { DATA_SUBJECT_PROCESS_ACTIONS, findReceiptIds } from "./email-lookup";
import { canonicalReceiptDelta } from "./receipts";
import { planErasure, type ErasureDelta } from "./erasure-plan";
import { readErasureRows, type ErasureRow } from "./erasure-adapters";
import { VolunteerWaiverErasureManualReviewError, type DataSubjectDb } from "./subject";
import { readContactRegistrations, parentIdentityEmail, copiedEmailMatches } from "./copied-identity";
export const ERASURE_POLICIES = Object.freeze([...PRIMARY_MODELS, ...COVERAGE_MODELS].sort((a, b) => a.model.localeCompare(b.model)));
// These projections contain raw third-party values. Keep them in memory only: never
// persist, log, or return them as a job step result (P5 / lane 489e).
export type RetainedErasureRow = { identityEmail?: string; model: string; id: string; projection: Readonly<Record<string, unknown>> };
export type ErasureObservation = {
  phoneOnlyRetained?: boolean;
  copiedIdentityRetained?: boolean;
  passReceiptIds?: readonly string[];
  discoveredIds?: Readonly<Record<string, readonly string[]>>;
  subject: CoverageContext; ids: Readonly<Record<string, readonly string[]>>; ledgerIds: readonly string[];
  retained: readonly RetainedErasureRow[];
};
export type ErasureTarget = { model: string; row: ErasureRow; delta: ErasureDelta; identityEmail?: string };
/** Distinguishes the shared discovery budget from provider or database failures. */
export class SubjectRowLimitError extends Error {
  constructor() { super("ERASURE_ROW_LIMIT_EXCEEDED"); }
}
const roots = ["Registration", "CfpSubmission", "VolunteerProfile", "CrmContact"];
function processRow(model: string, row: ErasureRow): boolean {
  return (model === "AuditLog" || model === "DomainEvent") && DATA_SUBJECT_PROCESS_ACTIONS.some(a => a === (model === "AuditLog" ? row.action : row.name));
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
/** Shared indexed discovery for fixed-identity erasure and export. */
export async function discoverSubjectRows(db: DataSubjectDb, input: CoverageContext, maxRows = 5000, passReceiptIds: readonly string[] = []) {
  const subject = { ...subjectCoverageContext({ subjectEmail: input.subjectEmail, phones: input.phones, clerkIds: input.clerkIds }), contactEmails: input.contactEmails };
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new Error("Invalid erasure pass budget");
  let phoneOnlyRetained = false, copiedIdentityRetained = false;
  const candidates = new Set<string>();
  const onCandidate = (model: string, id: string) => {
    if (model === "AuditLog" && passReceiptIds.includes(id)) return;
    candidates.add(`${model}:${id}`);
    if (candidates.size > maxRows) throw new SubjectRowLimitError();
  };
  const options = { onCopiedIdentityMismatch: () => { copiedIdentityRetained = true; }, excludePhoneOnly: true, onPhoneOnly: () => { phoneOnlyRetained = true; }, onCandidate };
  const registrationEmails: Record<string, string> = {}, cfpEmails: Record<string, string> = {};
  const primary = await harvestSubjectCoverage(db, subject, { ...options, models: PRIMARY_MODELS.filter(s => !s.ownedVia),
    onOwnedRow: (model, row) => {
      if (model === "Registration") registrationEmails[row.id] = parentIdentityEmail(row.email, input.registrationEmails?.[row.id], subject.subjectEmail);
      if (model === "CfpSubmission") cfpEmails[row.id] = parentIdentityEmail(row.email, input.cfpEmails?.[row.id], subject.subjectEmail);
    },
  });
  subject.registrationIds = primary.idsByDelegate.registration ?? [];
  subject.registrationEmails = registrationEmails;
  subject.cfpIds = primary.idsByDelegate.cfpSubmission ?? [];
  subject.cfpEmails = cfpEmails;
  subject.contactRegistrations = await readContactRegistrations(db, subject.registrationIds, onCandidate);
  subject.volunteerIds = primary.idsByDelegate.volunteerProfile ?? [];
  const rest = await harvestSubjectCoverage(db, subject, { ...options, models: [...PRIMARY_MODELS.filter(s => s.ownedVia), ...COVERAGE_MODELS] });
  const ids = Object.fromEntries(ERASURE_POLICIES.map(s => [s.model, [...primary.idsByDelegate[s.delegate] ?? [], ...rest.idsByDelegate[s.delegate] ?? []]]));
  return { subject, ids, phoneOnlyRetained, copiedIdentityRetained, onCandidate };
}
/** Read-only discovery. The pass binds email/account to the claim and re-reads rows;
 * retained projections are trusted in-memory continuity evidence, never external input. */
export async function discoverErasure(db: DataSubjectDb, input: CoverageContext, retained: readonly RetainedErasureRow[] = [], maxRows = 5000, options: { sameSnapshot?: boolean; passReceiptIds?: readonly string[] } = {}): Promise<ErasureObservation> {
  const { subject, ids, phoneOnlyRetained, copiedIdentityRetained, onCandidate } = await discoverSubjectRows(db, { ...input, contactEmails: Object.fromEntries(retained.filter(row => row.model === "CrmContact" && row.identityEmail).map(row => [row.id, row.identityEmail!])), cfpEmails: Object.fromEntries(retained.filter(row => row.model === "CfpSubmission" && row.identityEmail).map(row => [row.id, row.identityEmail!])), registrationEmails: Object.fromEntries(retained.filter(row => row.model === "Registration" && row.identityEmail).map(row => [row.id, row.identityEmail!])) }, maxRows, options.passReceiptIds);
  const ledgerIds = [...new Set(await discoverLedgerIds(db, subject.subjectEmail))].sort();
  ledgerIds.forEach(id => onCandidate("DataSubjectRequest", id));
  const key = subjectLedgerKey(subject.subjectEmail);
  for (const model of ["AuditLog", "DomainEvent"] as const) {
    const candidates = await findReceiptIds(db, model, key);
    if (model === "AuditLog") for (let offset = 0; offset < ledgerIds.length; offset += 100) {
      await readAll({ findMany: args => db.auditLog.findMany(args as Parameters<DataSubjectDb["auditLog"]["findMany"]>[0]) }, { model },
        { entityType: "DataSubjectRequest", entityId: { in: ledgerIds.slice(offset, offset + 100) }, action: { in: [...DATA_SUBJECT_PROCESS_ACTIONS] } }, row => {
          onCandidate(model, row.id);
          candidates.push(row.id);
          return false;
        });
    }
    candidates.forEach(id => onCandidate(model, id));
    const rows = await readErasureRows(db, model, candidates);
    if (options.sameSnapshot && rows.length !== new Set(candidates).size) throw new Error("ERASURE_INCOMPLETE_READ");
    for (const row of rows) {
      const payload = row[model === "AuditLog" ? "diff" : "payload"] as Record<string, unknown> | null;
      if (!processRow(model, row)) throw new Error("Invalid receipt candidate");
      if (ledgerIds.includes(String(model === "AuditLog" ? row.entityId : payload?.requestId)) || payload?.subjectKey === key) {
        canonicalReceiptDelta(model, row, { subjectEmail: subject.subjectEmail, requestIds: ledgerIds });
        ids[model].push(row.id);
      }
    }
  }
  // Only IDs discovered in this snapshot must survive its re-read. Earlier retained rows may be deleted.
  const discoveredIds = structuredClone(ids);
  for (const row of retained) {
    if (!ERASURE_POLICIES.some(s => s.model === row.model)) throw new Error("Unknown retained erasure model");
    onCandidate(row.model, row.id);
    ids[row.model].push(row.id);
  }
  return freeze(structuredClone({ copiedIdentityRetained, phoneOnlyRetained, passReceiptIds: options.passReceiptIds, discoveredIds, subject, ids: Object.fromEntries(Object.entries(ids).map(([model, values]) => [model, [...new Set(values)].sort()])), ledgerIds, retained }));
}
export function erasureRowCount(observation: ErasureObservation): number {
  return observation.ledgerIds.length + Object.values(observation.ids).reduce((sum, ids) => sum + ids.length, 0)
    - (observation.ids.AuditLog?.filter(id => observation.passReceiptIds?.includes(id)).length ?? 0);
}
/** Re-read selected rows and registration contact links with the same ownership predicate as discovery. */
export async function readSubjectRows(db: DataSubjectDb, observation: Pick<ErasureObservation, "subject" | "ids">, requiredIds?: Readonly<Record<string, readonly string[]>>) {
  const current = new Map<string, ErasureRow[]>();
  for (const model of Object.keys(observation.ids).sort()) {
    if (!ERASURE_POLICIES.some(s => s.model === model)) throw new Error("Unknown erasure model");
    const rows = await readErasureRows(db, model, observation.ids[model]);
    const readIds = new Set(rows.map(row => row.id));
    if (requiredIds && requiredIds[model].some(id => !readIds.has(id))) throw new Error("ERASURE_INCOMPLETE_READ");
    current.set(model, rows);
  }
  const contactEmails: Record<string, string> = {};
  const context = { ...observation.subject, contactEmails, phones: [], registrationIds: [] as string[], cfpIds: [] as string[], volunteerIds: [] as string[] };
  const cfpEmails: Record<string, string> = {}, registrationEmails: Record<string, string> = {};
  context.cfpEmails = cfpEmails;
  context.registrationEmails = registrationEmails;
  context.contactRegistrations = {};
  const contacts: string[] = [];
  for (const model of roots) {
   if (model === "CrmContact") context.contactRegistrations = requiredIds ? observation.subject.contactRegistrations ?? {} : await readContactRegistrations(db, context.registrationIds);
   for (const row of current.get(model) ?? []) {
    const spec = ERASURE_POLICIES.find(s => s.model === model)!;
    if (!coverageRowMatches(spec, row, context)) throw new Error("Erasure ownership changed");
    if (model === "Registration") {
      context.registrationIds.push(row.id);
      registrationEmails[row.id] = parentIdentityEmail(row.email, observation.subject.registrationEmails?.[row.id], context.subjectEmail);
      if (observation.subject.registrationEmails?.[row.id] && !copiedEmailMatches(registrationEmails[row.id], observation.subject.registrationEmails[row.id])) throw new Error("Erasure ownership changed");
    }
    if (model === "CfpSubmission") {
      context.cfpIds.push(row.id);
      cfpEmails[row.id] = parentIdentityEmail(row.email, observation.subject.cfpEmails?.[row.id], context.subjectEmail);
      if (observation.subject.cfpEmails?.[row.id] && !copiedEmailMatches(cfpEmails[row.id], observation.subject.cfpEmails[row.id])) throw new Error("Erasure ownership changed");
    }
    if (model === "CrmContact" && contactOwnsDependents(row, context)) {
      contacts.push(row.id);
      contactEmails[row.id] = parentIdentityEmail(row.email, observation.subject.contactEmails?.[row.id], context.subjectEmail, row.id);
    }
    if (model === "VolunteerProfile") context.volunteerIds.push(row.id);
  }
  }
  return { current, context, contacts };
}
export async function inspectErasureObservation(db: DataSubjectDb, observation: ErasureObservation, sameSnapshot = false): Promise<ErasureTarget[]> {
  if (sameSnapshot && !observation.discoveredIds) throw new Error("ERASURE_INCOMPLETE_READ");
  const { current, context, contacts } = await readSubjectRows(db, observation, sameSnapshot ? observation.discoveredIds : undefined);
  for (const row of current.get("VolunteerProfile") ?? []) {
    if (!Array.isArray(row.waiverAcceptances) || row.waiverAcceptances.some(r => !r || typeof r.id !== "string")) throw new Error("Unverifiable waiver evidence");
    const evidence = await readErasureRows(db, "VolunteerWaiverAcceptance", row.waiverAcceptances.map(r => r.id));
    if (evidence.length !== row.waiverAcceptances.length || evidence.some(r => r.profileId !== row.id || r.eventId !== row.eventId)) throw new Error("Unverifiable waiver evidence");
    if (evidence.length) throw new VolunteerWaiverErasureManualReviewError();
  }
  const targets: ErasureTarget[] = [];
  for (const spec of ERASURE_POLICIES) for (const row of current.get(spec.model) ?? []) {
    if (spec.ownership === "config") continue;
    let delta: ErasureDelta;
    if (processRow(spec.model, row)) delta = canonicalReceiptDelta(spec.model as "AuditLog" | "DomainEvent", row, { subjectEmail: context.subjectEmail, requestIds: observation.ledgerIds });
    else if (coverageRowMatches(spec, row, context, contacts)) delta = planErasure(spec, row, { owned: true }, { ...context, phones: observation.subject.phones });
    else {
      const prior = observation.retained.find(p => p.model === spec.model && p.id === row.id);
      if (spec.ownedVia || !prior || !Object.entries(prior.projection).every(([field, value]) => isDeepStrictEqual(row[field], value))) throw new Error("Erasure ownership changed");
      delta = {};
    }
    const identities = spec.model === "Registration" ? context.registrationEmails : spec.model === "CfpSubmission" ? context.cfpEmails : spec.model === "CrmContact" ? context.contactEmails : undefined;
    targets.push({ model: spec.model, row, delta, ...(identities?.[row.id] ? { identityEmail: identities[row.id] } : {}) });
  }
  return targets;
}
