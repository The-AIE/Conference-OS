/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  erasureKeyBytes, isAnonymizedEmail, volunteerErasedAlias,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
} from './alias';
import {
  COVERAGE_MODELS,
} from './coverage-models';
import type { PrimaryModel as CoverageModel } from './primary-models';
import type { AnchorName } from './inventory';
import { DATA_SUBJECT_PROCESS_ACTIONS, findIdsByLowerEmail, findIdsByLowerPrefix, findReceiptIds, type EmailLookupTable } from './email-lookup';
import {
  emailValueMatches,
  rewriteReceiptEmails,
} from './redact';

import { findIdsByPhone, phoneValueMatches, subjectPhoneDigits, phoneDigitVariants, type PhoneLookupTable } from './phone-lookup';

import { COPIED_REGISTRATION_MODELS, copiedEmailMatches, type ParentEmails, type ContactRegistrations } from "./copied-identity";

const PAGE = 100;
const RECEIPT_ID_BATCH = 1000;

export type CoverageContext = {
  cfpEmails?: ParentEmails;
  registrationEmails?: ParentEmails;
  contactRegistrations?: ContactRegistrations;
  subjectEmail: string;
  registrationIds: readonly string[];
  clerkIds: readonly string[];
  cfpIds: readonly string[];
  volunteerIds: readonly string[];
  /** Canonical digits from subjectCoverageContext, validated before discovery. */
  phones: readonly string[];
};

type Row = Record<string, unknown> & { id: string };

type Delegate = {
  findMany: (args: Record<string, unknown>) => Promise<unknown>;
};
type Bag = Record<AnchorName, Set<string>> & {
  subjectEmail: string;
  emails: string[];
  phones: Set<string>;
  aliasPrefixes: readonly string[];
  options?: CoverageOptions;
  cfpEmails: ParentEmails;
  registrationEmails: ParentEmails;
  contactRegistrations: ContactRegistrations;
};
const ANCHORS: readonly AnchorName[] = [
  'registration',
  'clerk',
  'contact',
  'cfp',
  'volunteer',
  'chat',
  'case',
  'subject',
];
type CoverageOptions = {
  /** Erasure requires address/account ownership; export must also exclude phone-only rows. */
  excludePhoneOnly?: boolean;
  onPhoneOnly?: () => void;
  onCopiedIdentityMismatch?: () => void;
  onCandidate?: (model: string, id: string) => void;
  /** Catalog to walk. Defaults to COVERAGE_MODELS. Selection does not depend on its order. */
  models?: readonly CoverageModel[];
  /** Queries in flight, 1–4. Default 1 suits serverless single-connection pools. */
  concurrency?: number;
};
export type CoverageHarvest = {
  subjectEmail: string;
  emails: string[];
  phones: string[];
  anchors: Record<AnchorName, string[]>;
  idsByDelegate: Record<string, string[]>;
};
function bagFrom(ctx: CoverageContext): Bag {
  if (ctx.phones.some((phone) => !/^[0-9]{7,}$/.test(phone) || phone.startsWith('00'))) {
    throw new Error('Subject phone must contain at least seven digits in canonical form; use subjectCoverageContext');
  }
  const subjectEmail = normalizeSubjectEmail(ctx.subjectEmail);
  const emails = subjectEmailLookupValues(subjectEmail);
  const bag = {
    subjectEmail, cfpEmails: ctx.cfpEmails ?? {}, registrationEmails: ctx.registrationEmails ?? {}, contactRegistrations: ctx.contactRegistrations ?? {},
    aliasPrefixes: Object.freeze(emails.filter(isAnonymizedEmail).map(email => email.slice(0, email.indexOf('@')) + '.')),
    emails, phones: new Set(ctx.phones),
  } as Bag;
  for (const anchor of ANCHORS) bag[anchor] = new Set();
  for (const id of ctx.registrationIds) bag.registration.add(id);
  for (const id of ctx.clerkIds) bag.clerk.add(id);
  for (const id of ctx.cfpIds) bag.cfp.add(id);
  for (const id of ctx.volunteerIds) bag.volunteer.add(id);
  return bag;
}
function uniqueIds(ids: readonly string[] | undefined): string[] {
  return [...new Set((ids ?? []).filter((id) => id.length > 0))];
}
/**
 * Fixed person set: requested email, verified Clerk ids, and a request-supplied
 * phone. Own Registration, CfpSubmission, VolunteerProfile, and CrmContact ids — matched on
 * that set, never taken from a linked row — select owned one-per records.
 * Those record ids are not new person identifiers. Rows do not add identifiers.
 */
export function subjectCoverageContext(input: {
  subjectEmail: string;
  clerkIds?: readonly string[];
  phones?: readonly string[];
  registrationIds?: readonly string[];
  cfpIds?: readonly string[];
  volunteerIds?: readonly string[];
}): CoverageContext {
  const phones = [...new Set((input.phones ?? []).flatMap((phone) => {
    const digits = subjectPhoneDigits(phone);
    if (digits === null) throw new Error('Subject phone must contain at least seven digits after normalization');
    return phoneDigitVariants(phone);
  }))];
  return {
    subjectEmail: input.subjectEmail, registrationIds: uniqueIds(input.registrationIds), clerkIds: uniqueIds(input.clerkIds), cfpIds: uniqueIds(input.cfpIds),
    volunteerIds: uniqueIds(input.volunteerIds), phones,
  };
}
function requireDelegate(db: object, name: string): Delegate {
  const raw = (db as Record<string, unknown>)[name];
  if (!raw || typeof raw !== 'object') {
    throw new Error(
      `coverage cannot read ${name}; refusing to treat the table as empty`,
    );
  }
  const found = raw as { findMany?: unknown };
  if (typeof found.findMany !== 'function') {
    throw new Error(
      `coverage cannot read ${name}; refusing to treat the table as empty`,
    );
  }
  return { findMany: found.findMany as Delegate['findMany'] };
}

function preflight(db: object, models: readonly CoverageModel[]) {
  for (const spec of models) {
    for (const [, , kindField, kindValue] of spec.id ?? []) {
      if ((kindField !== undefined || kindValue !== undefined) && (!kindField?.trim() || !kindValue?.trim())) {
        throw new Error(`${spec.model} kind selector requires both a kind column and value`);
      }
    }
    const fields = (spec.id ?? []).filter(([, anchor]) => RECORD_ANCHORS.has(anchor)).map(([field]) => field);
    if (fields.some((field) => !spec.ownedVia?.includes(field)) ||
        spec.ownedVia?.some((field) => !fields.includes(field))) {
      throw new Error(`${spec.model} must declare each record selector in ownedVia`);
    }
  }
  return models.map((spec) => ({
    spec,
    del: requireDelegate(db, spec.delegate),
  }));
}
/** Actor match is a person identifier. Own record ids are not actor ids. */
function actorLookupIds(bag: Bag): string[] {
  const ids = new Set<string>(bag.emails);
  for (const id of bag.clerk) if (id.length > 0) ids.add(id);
  return [...ids];
}
const RECORD_ANCHORS: ReadonlySet<AnchorName> = new Set([
  'registration',
  'cfp',
  'volunteer',
  'contact',
]);
/**
 * Registration, CFP, and volunteer ids select an owned one-per row that names
 * the key. They do not select a linked row, a config row, or an actor log.
 */
function recordAnchorApplies(spec: CoverageModel, field: string, anchor: AnchorName): boolean {
  if (!RECORD_ANCHORS.has(anchor)) return true;
  if (spec.ownership !== 'owned') return false;
  return spec.ownedVia?.includes(field) ?? false;
}
// Retain the process receipts, including when the operator is the subject.
const PROCESS_ACTIONS = new Set<string>(DATA_SUBJECT_PROCESS_ACTIONS);
function isProcessReceipt(spec: CoverageModel, row: Row): boolean {
  const action = spec.model === 'AuditLog' ? row.action : spec.model === 'DomainEvent' ? row.name : undefined;
  return typeof action === 'string' && PROCESS_ACTIONS.has(action);
}
function receiptData(row: Row, bag: Bag): Record<string, unknown> | null {
  const data: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) {
    // The operator and receipt identity remain audit evidence, even for self-erasure.
    if (['id', 'actorId', 'action', 'name'].includes(field)) continue;
    const next = rewriteReceiptEmails(value, bag.subjectEmail);
    if (JSON.stringify(next) !== JSON.stringify(value)) data[field] = next;
  }
  return Object.keys(data).length > 0 ? data : null;
}
function rowAliasField(spec: CoverageModel, field: string): boolean {
  const op = spec.redact[field];
  return op === 'aliasRow' || (typeof op === 'object' && op.op === 'pairedAlias');
}
/** Reuse the discovery ownership predicate on an ID re-read; no candidate query grants ownership. */
export function coverageRowMatches(spec: CoverageModel, row: Row, ctx: CoverageContext, contactIds: readonly string[] = []): boolean {
  const bag = bagFrom(ctx);
  bag.contact = new Set(contactIds);
  for (const field of [...spec.email ?? [], ...spec.phone ?? [], ...(spec.id ?? []).map(([field]) => field), ...(spec.actor ? ['actorId'] : [])]) {
    if (!Object.hasOwn(row, field) || (row[field] !== null && typeof row[field] !== 'string')) throw new Error('Invalid ownership observation');
  }
  return rowMatches(spec, row, bag);
}
export function contactOwnsDependents(row: Row, ctx: CoverageContext): boolean {
  const spec = COVERAGE_MODELS.find(item => item.model === 'CrmContact')!;
  return contactMatches(row, bagFrom(ctx), spec);
}
function contactMatches(row: Row, bag: Bag, spec: CoverageModel): boolean {
  return rowMatches({ ...spec, phone: [] }, row, bag);
}
function rowMatches(spec: CoverageModel, row: Row, bag: Bag): boolean {
  if (isProcessReceipt(spec, row)) return receiptData(row, bag) !== null;
  for (const field of spec.email ?? []) {
    if (emailValueMatches(row[field], bag.emails) ||
      (rowAliasField(spec, field) && !isAnonymizedEmail(bag.subjectEmail) &&
        emailValueMatches(row[field], [volunteerErasedAlias(bag.subjectEmail, row.id)]))) return true;
  }
  for (const field of spec.phone ?? []) {
    if (phoneValueMatches(row[field], bag.phones)) return true;
  }
  for (const field of spec.emailList ?? []) {
    const value = row[field];
    if (Array.isArray(value) && value.some((item) => emailValueMatches(item, bag.emails))) {
      return true;
    }
  }
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    if (!recordAnchorApplies(spec, field, anchor)) continue;
    if (typeof row[field] !== 'string' || !bag[anchor].has(row[field])) continue;
    if (kindField && kindValue && row[kindField] !== kindValue) continue;
    if (anchor === "cfp" && spec.model === "SpeakerComm" && !copiedEmailMatches(row.recipientEmail, bag.cfpEmails[String(row[field])])) continue;
    if (anchor === "registration" && COPIED_REGISTRATION_MODELS.has(spec.model) && !copiedEmailMatches(row.email, bag.registrationEmails[String(row[field])])) continue;
    return true;
  }
  if (spec.model === "CrmContact" && (bag.contactRegistrations[row.id] ?? []).some(id => bag.registration.has(id) && copiedEmailMatches(row.email, bag.registrationEmails[id]))) return true;
  if (spec.actor && actorIsSubject(row.actorId, bag)) return true;
  return false;
}
/** Audit and domain rows stay covered when the actor is the subject by an exact identifier. */
function actorIsSubject(actorId: unknown, bag: Bag): boolean {
  if (typeof actorId !== 'string' || actorId.length === 0) return false;
  if (bag.clerk.has(actorId)) return true;
  return emailValueMatches(actorId, bag.emails);
}
async function readAll(
  del: Delegate, spec: CoverageModel, where: Record<string, unknown> | undefined,
  retain: (row: Row) => boolean = () => true,
): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const args: Record<string, unknown> = { orderBy: { id: 'asc' }, take: PAGE };
    if (where) args.where = where;
    if (cursor) {
      args.cursor = { id: cursor };
      args.skip = 1;
    }
    const page = await del.findMany(args);
    if (!Array.isArray(page)) {
      throw new Error(`${spec.model} findMany did not return a list; refusing to continue`);
    }
    for (const row of page) {
      if (!row || typeof row.id !== 'string' || row.id.length === 0) {
        throw new Error(`${spec.model} row has no id; refusing to continue`);
      }
      if (seen.has(row.id) || row.id === cursor) {
        throw new Error(`${spec.model} repeated id ${row.id}; refusing to continue`);
      }
      seen.add(row.id);
      if (retain(row)) rows.push(row);
    }
    if (page.length < PAGE) return rows;
    const last = page[page.length - 1];
    if (!last || last.id === cursor) {
      throw new Error(`${spec.model} cursor did not advance; refusing to continue`);
    }
    cursor = last.id;
  }
}
async function matchedEmailIds(
  db: object, spec: CoverageModel, bag: Bag,
): Promise<string[] | null> {
  const fields = spec.email ?? [];
  if (fields.length === 0) return [];
  const table = spec.model as EmailLookupTable;
  const { emails, aliasPrefixes } = bag;
  const results: (string[] | null)[] = [];
  for (const field of fields) {
    results.push(await findIdsByLowerEmail(db, table, field, emails));
    if (emails.length > 1 && rowAliasField(spec, field)) {
      results.push(await findIdsByLowerPrefix(db, table, field, aliasPrefixes));
    }
  }
  return results.some((ids) => ids === null) ? null : [...new Set(results.flatMap((ids) => ids ?? []))];
}
function whereFor(
  spec: CoverageModel, bag: Bag, emailIds: string[] | null, phoneIds: string[] | null, receiptIds: string[],
): Record<string, unknown> | null {
  const or: Record<string, unknown>[] = [];
  if (receiptIds.length > 0) or.push({ id: { in: receiptIds } });
  if (emailIds === null) {
    for (const field of spec.email ?? []) {
      for (const email of bag.emails) or.push({ [field]: { equals: email, mode: 'insensitive' } });
      if (rowAliasField(spec, field) && bag.emails.length > 1) for (const prefix of bag.aliasPrefixes)
        or.push({ [field]: { startsWith: prefix, mode: 'insensitive' } });
    }
  } else if (emailIds.length > 0) {
    or.push({ id: { in: emailIds } });
  }
  if (phoneIds === null) throw new Error(`${spec.model} phone discovery requires indexed SQL lookup`);
  if (phoneIds.length > 0) or.push({ id: { in: phoneIds } });
  for (const field of spec.emailList ?? []) {
    for (const email of bag.emails) or.push({ [field]: { has: email } });
  }
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    if (!recordAnchorApplies(spec, field, anchor)) continue;
    const ids = [...bag[anchor]];
    if (ids.length === 0) continue;
    if (kindField && kindValue) or.push({ [field]: { in: ids }, [kindField]: kindValue });
    else or.push({ [field]: { in: ids } });
  }
  if (spec.model === "CrmContact" && Object.keys(bag.contactRegistrations).length) or.push({ id: { in: Object.keys(bag.contactRegistrations) } });
  if (spec.actor) {
    const ids = actorLookupIds(bag);
    if (ids.length > 0) or.push({ actorId: { in: ids } });
  }
  return or.length === 0 ? null : { OR: or };
}
async function load(db: object, del: Delegate, spec: CoverageModel, bag: Bag): Promise<Row[]> {
  // Each model worker issues one query at a time, including nested selectors.
  const emailIds = await matchedEmailIds(db, spec, bag);
  const phoneResults: (string[] | null)[] = [];
  for (const field of spec.phone ?? []) {
    phoneResults.push(await findIdsByPhone(db, spec.model as PhoneLookupTable, field, [...bag.phones]));
  }
  const receiptIds = spec.model === 'AuditLog' || spec.model === 'DomainEvent'
    ? await findReceiptIds(db, spec.model, bag.subjectEmail) : [];
  const phoneIds = phoneResults.some((ids) => ids === null) ? null : [...new Set(phoneResults.flatMap((ids) => ids ?? []))];
  const retain = (row: Row): boolean => {
    bag.options?.onCandidate?.(spec.model, row.id);
    if (rowMatches(spec, row, bag)) {
      if (bag.options?.excludePhoneOnly && !rowMatches(spec, row, { ...bag, phones: new Set() })) {
        bag.options.onPhoneOnly?.();
        return false;
      }
      return true;
    }
    // Indexed receipt and alias-prefix queries return candidates; exact ownership
    // is established here once. Other selectors must return only subject rows.
    if (isProcessReceipt(spec, row)) return false;
    const prefixCandidate = (spec.email ?? []).some((field) =>
      rowAliasField(spec, field) && typeof row[field] === 'string' &&
      bag.aliasPrefixes.some((prefix) =>
        normalizeSubjectEmail(row[field] as string).startsWith(prefix)));
    if (prefixCandidate) return false;
    if (spec.model === "SpeakerComm" && typeof row.cfpSubmissionId === "string" && bag.cfp.has(row.cfpSubmissionId)) { bag.options?.onCopiedIdentityMismatch?.(); return false; }
    if (COPIED_REGISTRATION_MODELS.has(spec.model) && typeof row.registrationId === "string" && bag.registration.has(row.registrationId)) { bag.options?.onCopiedIdentityMismatch?.(); return false; }
    if (spec.model === "CrmContact" && bag.contactRegistrations[row.id]) { bag.options?.onCopiedIdentityMismatch?.(); return false; }
    throw new Error(`${spec.model} query returned row ${row.id}, which is not this subject`);
  };
  const rows = new Map<string, Row>();
  // Unicode-only receipt lookup can return every process-receipt id. Bound each
  // hydration query, including its cursor pages, instead of one enormous IN.
  for (let offset = 0; offset < Math.max(1, receiptIds.length); offset += RECEIPT_ID_BATCH) {
    const ids = receiptIds.slice(offset, offset + RECEIPT_ID_BATCH);
    const where = offset === 0 ? whereFor(spec, bag, emailIds, phoneIds, ids) : { id: { in: ids } };
    if (where === null) continue;
    for (const row of await readAll(del, spec, where, retain)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

function modelsOf(options: CoverageOptions | undefined): readonly CoverageModel[] {
  return options?.models ?? COVERAGE_MODELS;
}
function subjectModels(models: readonly CoverageModel[]): CoverageModel[] {
  return models.filter((spec) => spec.ownership !== 'config');
}
/** Select on the fixed set. CONFIG models are skipped. Rows do not add identifiers. */
async function seedContact(
  db: object, ready: ReturnType<typeof preflight>, bag: Bag, seen: Map<string, Set<string>>,
): Promise<void> {
  const found = ready.find((item) => item.spec.delegate === 'crmContact');
  if (!found) return;
  const rows = await load(db, found.del, found.spec, bag);
  seen.set(found.spec.delegate, new Set(rows.map((row) => row.id)));
  for (const row of rows) {
    if (contactMatches(row, bag, found.spec)) bag.contact.add(row.id);
  }
}
async function discover(
  db: object, ready: ReturnType<typeof preflight>, bag: Bag,
  seen: Map<string, Set<string>>, concurrency: number,
): Promise<void> {
  await seedContact(db, ready, bag, seen);
  const queue = ready.values();
  let aborted = false;
  let failure: unknown;
  await Promise.all(Array.from({ length: Math.min(concurrency, ready.length) }, async () => {
    while (!aborted) {
      const next = queue.next();
      if (next.done) break;
      const { spec, del } = next.value;
      if (spec.delegate === 'crmContact' && seen.has(spec.delegate)) continue;
      try {
        const rows = await load(db, del, spec, bag);
        const ids = seen.get(spec.delegate) ?? new Set<string>();
        if (!seen.has(spec.delegate)) seen.set(spec.delegate, ids);
        for (const row of rows) ids.add(row.id);
      } catch (error) {
        if (!aborted) failure = error;
        aborted = true;
      }
    }
  }));
  if (aborted) throw failure;
}
function snapshotHarvest(bag: Bag, seen: Map<string, Set<string>>): CoverageHarvest {
  const anchors = {} as Record<AnchorName, string[]>;
  for (const anchor of ANCHORS) anchors[anchor] = [...bag[anchor]];
  const idsByDelegate: Record<string, string[]> = {};
  for (const [name, ids] of seen) idsByDelegate[name] = [...ids];
  return {
    subjectEmail: bag.subjectEmail, emails: [...bag.emails], phones: [...bag.phones], anchors, idsByDelegate,
  };
}
/** Read-only harvest. Erasure and export orchestration are added in subsequent layers. */
export async function harvestSubjectCoverage(
  db: object, ctx: CoverageContext, options?: CoverageOptions,
): Promise<CoverageHarvest> {
  const concurrency = options?.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error('Discovery concurrency must be an integer from 1 to 4');
  }
  erasureKeyBytes();
  const models = subjectModels(modelsOf(options));
  const bag = bagFrom(ctx);
  bag.options = options;
  const seen = new Map<string, Set<string>>();
  await discover(db, preflight(db, models), bag, seen, concurrency);
  return snapshotHarvest(bag, seen);
}
