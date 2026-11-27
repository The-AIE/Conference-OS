/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail, isAnonymizedEmail, volunteerErasedAlias,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
} from './alias';
import {
  COVERAGE_MODELS,
  type CoverageModel,
} from './coverage-models';
import type { AnchorName } from './inventory';
import { findIdsByLowerEmail, findIdsByLowerPrefix, type EmailLookupTable } from './email-lookup';
import {
  emailValueMatches,
  nextData,
  rewriteReceiptEmails,
  projectExportedRow,
} from './redact';

import { findIdsByPhone, phoneValueMatches, subjectPhoneDigits, type PhoneLookupTable } from './phone-lookup';

const PAGE = 100;

export type CoverageContext = {
  subjectEmail: string;
  registrationIds: readonly string[];
  clerkIds: readonly string[];
  cfpIds: readonly string[];
  volunteerIds: readonly string[];
  phones: readonly string[];
};

type Row = Record<string, unknown> & { id: string };

type Delegate = {
  findMany: (args: Record<string, unknown>) => Promise<unknown>;
  updateMany?: (args: Record<string, unknown>) => Promise<unknown>;
};
type Bag = Record<AnchorName, Set<string>> & {
  subjectEmail: string;
  emails: string[];
  phones: Set<string>;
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
  /** Verification retains only rows whose erasure payload would change data. */
  pendingOnly?: boolean;
  /** Catalog to walk. Defaults to COVERAGE_MODELS. Selection does not depend on its order. */
  models?: readonly CoverageModel[];
};
export type CoverageHarvest = {
  subjectEmail: string;
  emails: string[];
  phones: string[];
  anchors: Record<AnchorName, string[]>;
  idsByDelegate: Record<string, string[]>;
};
export type CoverageWriteExtra = {
  clerkIds?: readonly string[];
  phones?: readonly string[];
};
function bagFrom(ctx: CoverageContext): Bag {
  const subjectEmail = normalizeSubjectEmail(ctx.subjectEmail);
  const bag = {
    subjectEmail,
    emails: subjectEmailLookupValues(subjectEmail), phones: new Set(ctx.phones.filter((phone) => subjectPhoneDigits(phone) !== null)),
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
  return {
    subjectEmail: input.subjectEmail, registrationIds: uniqueIds(input.registrationIds), clerkIds: uniqueIds(input.clerkIds), cfpIds: uniqueIds(input.cfpIds),
    volunteerIds: uniqueIds(input.volunteerIds), phones: (input.phones ?? []).filter((phone) => subjectPhoneDigits(phone) !== null),
  };
}
function requireDelegate(db: object, name: string, write: boolean): Delegate {
  const raw = (db as Record<string, unknown>)[name];
  if (!raw || typeof raw !== 'object') {
    throw new Error(
      `coverage cannot read ${name}; refusing to treat the table as empty`,
    );
  }
  const found = raw as { findMany?: unknown; updateMany?: unknown };
  if (typeof found.findMany !== 'function') {
    throw new Error(
      `coverage cannot read ${name}; refusing to treat the table as empty`,
    );
  }
  if (write && typeof found.updateMany !== 'function') {
    throw new Error(
      `coverage cannot write ${name}; refusing to treat the table as unchanged`,
    );
  }
  return {
    findMany: found.findMany as Delegate['findMany'],
    updateMany:
      typeof found.updateMany === 'function'
        ? (found.updateMany as Delegate['updateMany'])
        : undefined,
  };
}
function preflight(db: object, write: boolean, models: readonly CoverageModel[]) {
  return models.map((spec) => ({
    spec,
    del: requireDelegate(db, spec.delegate, write),
  }));
}
function recordIds(bag: Bag): string[] {
  const ids: string[] = [];
  for (const anchor of ANCHORS) {
    for (const id of bag[anchor]) if (id.length > 0) ids.push(id);
  }
  return ids;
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
  return (spec.ownershipJustification ?? '').includes(field);
}
// Retain the process receipts, including when the operator is the subject.
const DATA_SUBJECT_PROCESS_ACTIONS = new Set([
  'data_subject.erasure', 'data_subject.export', 'data_subject.watchdog_failed', 'data_subject.erasure_verified',
]);
function isProcessReceipt(spec: CoverageModel, row: Row): boolean {
  const action = spec.model === 'AuditLog' ? row.action : spec.model === 'DomainEvent' ? row.name : undefined;
  return typeof action === 'string' && DATA_SUBJECT_PROCESS_ACTIONS.has(action);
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
function rowMatches(spec: CoverageModel, row: Row, bag: Bag): boolean {
  if (isProcessReceipt(spec, row)) return receiptData(row, bag) !== null;
  for (const field of spec.email ?? []) {
    if (emailValueMatches(row[field], bag.emails) ||
      (spec.redact[field] === 'aliasRow' && !isAnonymizedEmail(bag.subjectEmail) &&
        emailValueMatches(row[field], [volunteerErasedAlias(bag.subjectEmail, row.id)]))) return true;
  }
  for (const field of spec.phone ?? []) {
    if (phoneValueMatches(row[field], [...bag.phones])) return true;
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
    return true;
  }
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
    const seen = new Set<string>();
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
  db: object, spec: CoverageModel, emails: readonly string[],
): Promise<string[] | null> {
  const fields = spec.email ?? [];
  if (fields.length === 0) return [];
  const table = spec.model as EmailLookupTable;
  const first = await findIdsByLowerEmail(db, table, fields[0]!, emails);
  if (first === null) return null;
  const ids = new Set(first);
  for (const field of fields.slice(1)) {
    for (const id of (await findIdsByLowerEmail(db, table, field, emails)) ?? []) ids.add(id);
  }
  for (const field of fields.filter((column) => emails.length > 1 && spec.redact[column] === 'aliasRow')) {
    const prefixes = emails.filter(isAnonymizedEmail).map((email) => email.slice(0, email.indexOf('@')) + '.');
    for (const id of (await findIdsByLowerPrefix(db, table, field, prefixes)) ?? []) ids.add(id);
  }
  return [...ids];
}
function whereFor(
  spec: CoverageModel, bag: Bag, emailIds: string[] | null, phoneIds: string[] | null,
): Record<string, unknown> | null {
  const or: Record<string, unknown>[] = [];
  if (spec.model === 'AuditLog' || spec.model === 'DomainEvent') {
    or.push({ [spec.model === 'AuditLog' ? 'action' : 'name']: { in: [...DATA_SUBJECT_PROCESS_ACTIONS] } });
  }
  if (emailIds === null) {
    for (const field of spec.email ?? []) {
      for (const email of bag.emails) or.push({ [field]: { equals: email, mode: 'insensitive' } });
      if (spec.redact[field] === 'aliasRow' && bag.emails.length > 1) for (const alias of bag.emails.filter(isAnonymizedEmail))
        or.push({ [field]: { startsWith: alias.slice(0, alias.indexOf('@')) + '.', mode: 'insensitive' } });
    }
  } else if (emailIds.length > 0) {
    or.push({ id: { in: emailIds } });
  }
  if (phoneIds === null) {
    for (const field of spec.phone ?? []) {
      for (const phone of bag.phones) or.push({ [field]: { equals: phone } });
    }
  } else if (phoneIds.length > 0) or.push({ id: { in: phoneIds } });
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
  if (spec.actor) {
    const ids = actorLookupIds(bag);
    if (ids.length > 0) or.push({ actorId: { in: ids } });
  }
  return or.length === 0 ? null : { OR: or };
}
async function load(db: object, del: Delegate, spec: CoverageModel, bag: Bag): Promise<Row[]> {
  const phoneIds = new Set<string>();
  let rawPhones = true;
  for (const field of spec.phone ?? []) {
    const ids = await findIdsByPhone(db, spec.model as PhoneLookupTable, field, [...bag.phones]);
    if (ids === null) rawPhones = false;
    else for (const id of ids) phoneIds.add(id);
  }
  const where = whereFor(spec, bag, await matchedEmailIds(db, spec, bag.emails), rawPhones ? [...phoneIds] : null);
  if (where === null) return [];
  // Legacy JSON receipts may mention the address at any depth. Filter each page
  // immediately; unrelated receipts and their ids do not accumulate in memory.
  const rows = await readAll(del, spec, where,
    (row) => !isProcessReceipt(spec, row) || rowMatches(spec, row, bag));
  for (const row of rows) {
    if (!rowMatches(spec, row, bag)) {
      throw new Error(
        `${spec.model} query returned row ${row.id}, which is not this subject`,
      );
    }
  }
  return rows;
}
async function writeRows(
  del: Delegate, spec: CoverageModel, rows: readonly Row[], bag: Bag,
): Promise<number> {
  const groups = new Map<string, { ids: string[]; data: Record<string, unknown> }>();
  const subject = {
    subjectEmail: bag.subjectEmail, emails: bag.emails, phones: bag.phones, clerk: bag.clerk, ids: recordIds(bag),
  };
  for (const row of rows) {
    const data = isProcessReceipt(spec, row) ? receiptData(row, bag) : nextData(spec, row, subject);
    if (!data) continue;
    const key = JSON.stringify(data);
    const existing = groups.get(key);
    if (existing) existing.ids.push(row.id);
    else groups.set(key, { ids: [row.id], data });
  }
  if (groups.size === 0) return 0;
  if (typeof del.updateMany !== 'function') {
    throw new Error(
      `coverage cannot write ${spec.delegate}; refusing to treat the table as unchanged`,
    );
  }
  let updated = 0;
  for (const group of groups.values()) {
    const result = await del.updateMany({
      where: { id: { in: group.ids } }, data: group.data,
    });
    const count = (result as { count?: unknown } | null)?.count;
    if (typeof count !== 'number' || !Number.isFinite(count)) {
      throw new Error(`${spec.model} updateMany did not return a row count`);
    }
    if (count !== group.ids.length) {
      throw new Error(
        `${spec.model} updateMany wrote ${count} of ${group.ids.length} rows`,
      );
    }
    updated += count;
  }
  return updated;
}
function modelsOf(options: CoverageOptions | undefined): readonly CoverageModel[] {
  return options?.models ?? COVERAGE_MODELS;
}
function subjectModels(models: readonly CoverageModel[]): CoverageModel[] {
  return models.filter((spec) => spec.ownership !== 'config');
}
/** Select on the fixed set. CONFIG models are skipped. Rows do not add identifiers. */
async function seedContact(
  db: object, ready: ReturnType<typeof preflight>, bag: Bag,
): Promise<void> {
  if (bag.contact.size > 0) return;
  const found = ready.find((item) => item.spec.delegate === 'crmContact');
  if (!found) return;
  for (const row of await load(db, found.del, found.spec, bag)) bag.contact.add(row.id);
}
async function discover(
  db: object, ready: ReturnType<typeof preflight>, bag: Bag,
  seen?: Map<string, Set<string>>,
  pendingOnly = false,
): Promise<void> {
  await seedContact(db, ready, bag);
  for (const { spec, del } of ready) {
    const rows = await load(db, del, spec, bag);
    if (!seen) continue;
    const ids = seen.get(spec.delegate) ?? new Set<string>();
    if (!seen.has(spec.delegate)) seen.set(spec.delegate, ids);
    for (const row of rows) {
      if (pendingOnly && !(isProcessReceipt(spec, row) ? receiptData(row, bag) : nextData(spec, row, {
        subjectEmail: bag.subjectEmail, emails: bag.emails, phones: bag.phones,
        clerk: bag.clerk, ids: recordIds(bag),
      }))) continue;
      ids.add(row.id);
    }
  }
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
function bagFromHarvest(harvest: CoverageHarvest): Bag {
  const bag = bagFrom({
    subjectEmail: harvest.subjectEmail, registrationIds: [], clerkIds: [], cfpIds: [], volunteerIds: [], phones: [],
  });
  bag.emails = [...harvest.emails];
  bag.phones = new Set(harvest.phones);
  for (const anchor of ANCHORS) bag[anchor] = new Set(harvest.anchors[anchor] ?? []);
  return bag;
}
function addExtra(bag: Bag, extra: CoverageWriteExtra | undefined) {
  if (!extra) return;
  for (const id of extra.clerkIds ?? []) if (id.length > 0) bag.clerk.add(id);
  for (const phone of extra.phones ?? []) if (subjectPhoneDigits(phone) !== null) bag.phones.add(phone);
}
/** Indexed harvest of coverage row ids. Writes stay with the caller. */
export async function harvestSubjectCoverage(
  db: object, ctx: CoverageContext, options?: CoverageOptions,
): Promise<CoverageHarvest> {
  anonymizeEmail(ctx.subjectEmail);
  const models = subjectModels(modelsOf(options));
  const bag = bagFrom(ctx);
  const seen = new Map<string, Set<string>>();
  await discover(db, preflight(db, false, models), bag, seen, options?.pendingOnly);
  return snapshotHarvest(bag, seen);
}
/** Re-read harvested ids by primary key, then keep rows that still match the fixed set. */
export async function writeHarvestedCoverage(
  db: object, harvest: CoverageHarvest, extra?: CoverageWriteExtra, options?: CoverageOptions,
): Promise<number> {
  const models = subjectModels(modelsOf(options));
  const bag = bagFromHarvest(harvest);
  addExtra(bag, extra);
  // Contacts are discovered here, unlike the registration/CFP/volunteer parents
  // rechecked by the erasure orchestrator. Refresh before any parent is redacted.
  if (bag.contact.size > 0) {
    const spec = COVERAGE_MODELS.find((model) => model.delegate === 'crmContact')!;
    const contacts = await readAll(requireDelegate(db, spec.delegate, false), spec, {
      id: { in: [...bag.contact] },
    });
    bag.contact = new Set(contacts.filter((row) => rowMatches(spec, row, bag)).map((row) => row.id));
  }
  let updated = 0;
  for (const spec of models) {
    const ids = harvest.idsByDelegate[spec.delegate] ?? [];
    if (ids.length === 0) continue;
    const del = requireDelegate(db, spec.delegate, true);
    const rows = (await readAll(del, spec, { id: { in: ids } })).filter((row) =>
      rowMatches(spec, row, bag),
    );
    updated += await writeRows(del, spec, rows, bag);
  }
  return updated;
}
export async function eraseSubjectCoverage(
  db: object, ctx: CoverageContext, options?: CoverageOptions,
): Promise<number> {
  return writeHarvestedCoverage(db, await harvestSubjectCoverage(db, ctx, options), undefined, options);
}
export async function exportSubjectCoverage(
  db: object, ctx: CoverageContext,
  options?: CoverageOptions,
): Promise<Record<string, Row[]>> {
  anonymizeEmail(ctx.subjectEmail);
  const models = subjectModels(modelsOf(options));
  const ready = preflight(db, false, models);
  const bag = bagFrom(ctx);
  await discover(db, ready, bag);
  const subject = {
    emails: bag.emails, phones: [...bag.phones], ids: recordIds(bag), clerkIds: [...bag.clerk],
  };
  const out: Record<string, Row[]> = {};
  for (const { spec, del } of ready) {
    const rows = await load(db, del, spec, bag);
    if (rows.length === 0) continue;
    out[spec.model] = rows.map((row) => projectExportedRow(spec, row, subject));
  }
  return out;
}

/** Model names for a harvest made with pendingOnly verification enabled. */
export function pendingCoverageModels(harvest: CoverageHarvest): string[] {
  return COVERAGE_MODELS.filter((spec) => (harvest.idsByDelegate[spec.delegate]?.length ?? 0) > 0)
    .map((spec) => spec.model);
}
