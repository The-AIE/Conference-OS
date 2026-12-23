/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { COPIED_REGISTRATION_MODELS, copiedEmailMatches } from "./copied-identity";
import { findUserIdsWithVerifiedEmail } from "@/lib/identity/provider";
import { erasureKeyBytes, isAnonymizedEmail, isValidSubjectEmail, normalizeSubjectEmail, subjectEmailLookupValues } from "./alias";
import { coverageRowMatches, subjectCoverageContext } from "./coverage";
import { discoverSubjectRows, readSubjectRows, ERASURE_POLICIES, SubjectRowLimitError } from "./erasure-discovery";
import { DATA_SUBJECT_PROCESS_ACTIONS } from "./email-lookup";
import { EXPORT_POLICIES, validateExportPolicy } from "./export-fields";
import { projectExportRow, type ExportProvenance } from "./export-projection";
import { ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS, ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, type DataSubjectTransactionalDb } from "./subject";
import type { PrimaryModel } from "./primary-models";
import type { ErasureRow } from "./erasure-adapters";

export type ExportCollectionInput = { subjectEmail: string; verifiedPhones?: readonly string[] };
export type ExportCollection = { models: Record<string, Record<string, unknown>[]>; rowCount: number };
/** Fixed, subject-free outcome; other collection failures stay generic. */
export class ExportRowLimitError extends Error {
  constructor() { super("EXPORT_ROW_LIMIT_EXCEEDED"); }
}

const MAX_ROWS = 5_000;
const parents: Record<string, string> = { registration: "Registration", cfp: "CfpSubmission", volunteer: "VolunteerProfile", contact: "CrmContact" };
function invalid(): never { throw new Error("EXPORT_COLLECTION_FAILED"); }
function plainInput(input: ExportCollectionInput): void {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).some(key =>
    typeof key !== "string" || !["subjectEmail", "verifiedPhones"].includes(key) || !Object.getOwnPropertyDescriptor(input, key)?.enumerable ||
    !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key)!, "value"))) invalid();
  if (typeof input.subjectEmail !== "string" || !isValidSubjectEmail(input.subjectEmail) ||
    (input.verifiedPhones !== undefined && (!Array.isArray(input.verifiedPhones) || input.verifiedPhones.some(phone => typeof phone !== "string")))) invalid();
}
type Read = Awaited<ReturnType<typeof readSubjectRows>>;
/** Direct copied identities stand independently; parent-only histories retain transfer restrictions. */
function provenance(spec: PrimaryModel, row: ErasureRow, read: Read): ExportProvenance {
  const rowCreatedAt = row.createdAt as Date | null | undefined;
  const directlyOwned = (spec.email?.length || spec.id?.some(([, anchor]) => anchor === "clerk")) && coverageRowMatches(
    { ...spec, phone: [], emailList: [], id: spec.id?.filter(([, anchor]) => anchor === "clerk"), actor: false }, row, { ...read.context, contactRegistrations: {} }, []);
  if (directlyOwned && (COPIED_REGISTRATION_MODELS.has(spec.model) || spec.model === "CrmContact")) {
    const byEmail = coverageRowMatches({ ...spec, phone: [], emailList: [], id: [], actor: false }, row, { ...read.context, contactRegistrations: {} }, []);
    return { by: byEmail ? "email" : "clerk", rowCreatedAt };
  }
  const links = (spec.id ?? []).filter(([field, anchor]) => spec.ownedVia?.includes(field) && parents[anchor] && row[field] !== null);
  if (spec.model === "CrmContact") {
    const registrationId = read.context.contactRegistrations?.[row.id]?.find(id => copiedEmailMatches(row.email, read.context.registrationEmails?.[id], row.id));
    if (registrationId) links.push(["__registration", "registration"]);
    if (registrationId) row = { ...row, __registration: registrationId };
  }
  const parentEvidence = links.map(([field, anchor]) => {
    const model = parents[anchor];
    const parent = read.current.get(model)?.find(candidate => candidate.id === row[field]);
    if (!parent) return undefined;
    const parentSpec = ERASURE_POLICIES.find(candidate => candidate.model === model)!;
    return { model, parent, proof: provenance(parentSpec, parent, read) };
  });
  // A missing registration parent cannot establish its transfer history, even for a Clerk hit.
  const unknownParent = links.some(([, anchor], index) => anchor === "registration" && !parentEvidence[index]);
  const registration = parentEvidence.find(item => item?.model === "Registration");
  if (registration && (!Object.hasOwn(registration.parent, "transferredAt") || registration.parent.transferredAt === undefined)) invalid();
  // Transfer timestamps use the app clock; child creation uses the database clock.
  // Equality is restricted; an explicit post-transfer marker is deferred to #498.
  const inheritedTransfer = parentEvidence.find(item => item?.proof.by === "parent")?.proof.parentTransferredAt;
  const parentTransferredAt = (registration?.parent.transferredAt ?? inheritedTransfer) as Date | null | undefined;
  const timing = { rowCreatedAt, ...(registration ? { parentTransferredAt } : {}) };
  const matches = (email: PrimaryModel["email"], id: PrimaryModel["id"]) => coverageRowMatches(
    { ...spec, email, emailList: [], phone: [], id, actor: false }, row, { ...read.context, contactRegistrations: {} }, read.contacts);
  // Log/receipt fields already use strict projection; receipt postfilters cannot prove authorship.
  if (spec.actor) {
    const action = spec.model === "AuditLog" ? row.action : row.name;
    return { by: DATA_SUBJECT_PROCESS_ACTIONS.some(value => value === action) ? "receipt" : "actor", ...timing };
  }
  if (unknownParent) return { by: "unverified-parent", ...timing };
  if (spec.email?.length && matches(spec.email, [])) return { by: "email", ...timing };
  const clerk = spec.id?.filter(([, anchor]) => anchor === "clerk");
  if (clerk?.length && matches([], clerk)) return { by: "clerk", ...timing };
  if (parentEvidence.some(item => item && ["email", "clerk", "parent"].includes(item.proof.by))) {
    return { by: "parent", rowCreatedAt, parentTransferredAt: parentTransferredAt ?? null };
  }
  return invalid();
}

/** Internal read-only collector. verifiedPhones must come from a trusted verification boundary.
 * Input supplies the subject email and caller-verified phones; Clerk account IDs come only from
 * the identity provider before opening the snapshot. Input cannot supply model selection,
 * anchors or projection provenance. Phone-only rows are excluded before deriving dependent anchors.
 */
export async function collectSubjectExport(db: DataSubjectTransactionalDb, input: ExportCollectionInput): Promise<ExportCollection> {
  try {
    plainInput(input);
    erasureKeyBytes();
    const email = normalizeSubjectEmail(input.subjectEmail);
    const phones = [...input.verifiedPhones ?? []];
    const verified = await findUserIdsWithVerifiedEmail(email);
    if (!Array.isArray(verified) || verified.some(id => typeof id !== "string" || !/^user_[A-Za-z0-9]+$/.test(id))) invalid();
    const clerkIds = [...new Set(verified)];
    if (clerkIds.length > 1) invalid();
    const context = subjectCoverageContext({ subjectEmail: email, phones, clerkIds: isAnonymizedEmail(email) ? [] : clerkIds });
    const identity = { emails: subjectEmailLookupValues(email), phones, clerkUserIds: [...context.clerkIds] };
    return await db.$transaction(async tx => {
      if (typeof tx.$queryRaw !== "function") invalid();
      for (const policy of EXPORT_POLICIES) validateExportPolicy(policy);
      const observation = await discoverSubjectRows(tx, context);
      const expected = ERASURE_POLICIES.map(spec => spec.model).sort();
      if (Object.keys(observation.ids).sort().join() !== expected.join()) invalid();
      const rowCount = Object.values(observation.ids).reduce((sum, ids) => sum + ids.length, 0);
      if (rowCount > MAX_ROWS) throw new ExportRowLimitError();
      const read = await readSubjectRows(tx, observation, observation.ids);
      const models: ExportCollection["models"] = {};
      for (const policy of EXPORT_POLICIES) {
        const spec = ERASURE_POLICIES.find(candidate => candidate.model === policy.model);
        if (!spec || spec.ownership !== "owned" || spec.delegate !== policy.delegate) invalid();
        const rows = read.current.get(policy.model);
        if (!rows || rows.length !== observation.ids[policy.model].length) invalid();
        models[policy.model] = rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((row, index) => {
          if (!coverageRowMatches(spec, row, read.context, read.contacts)) invalid();
          return projectExportRow(policy.model, row, identity, index + 1, provenance(spec, row, read));
        });
      }
      if (Object.values(models).reduce((sum, rows) => sum + rows.length, 0) !== rowCount) invalid();
      return { models, rowCount };
    }, { isolationLevel: "RepeatableRead", timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS, maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS });
  } catch (error) {
    if (error instanceof ExportRowLimitError || error instanceof SubjectRowLimitError) throw new ExportRowLimitError();
    // Provider, lookup, decryption and database errors may contain another person's data.
    return invalid();
  }
}
