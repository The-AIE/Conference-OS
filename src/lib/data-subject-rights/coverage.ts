/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  anonymizeEmail,
  isAnonymizedEmail,
  isValidSubjectEmail,
  normalizeSubjectEmail,
  subjectEmailLookupValues,
} from './alias';
import {
  COVERAGE_MODELS,
  type CoverageModel,
} from './coverage-models';
import type { AnchorName } from './inventory';
import {
  emailValueMatches,
  nextData,
  projectExportedRow,
} from './redact';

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
  /** Catalog to walk. Defaults to COVERAGE_MODELS. Discovery does not depend on its order. */
  models?: readonly CoverageModel[];
  /** Growing passes allowed before the request fails closed. */
  passCap?: number;
};
export type CoverageHarvest = {
  subjectEmail: string;
  emails: string[];
  phones: string[];
  anchors: Record<AnchorName, string[]>;
  idsByDelegate: Record<string, string[]>;
};
export type CoverageWriteExtra = {
  registrationIds?: readonly string[];
  clerkIds?: readonly string[];
  cfpIds?: readonly string[];
  volunteerIds?: readonly string[];
  phones?: readonly string[];
  emails?: readonly string[];
};
function bagFrom(ctx: CoverageContext): Bag {
  const subjectEmail = normalizeSubjectEmail(ctx.subjectEmail);
  const bag = {
    subjectEmail,
    emails: subjectEmailLookupValues(subjectEmail),
    phones: new Set(ctx.phones.filter((phone) => phone.trim().length >= 5)),
  } as Bag;
  for (const anchor of ANCHORS) bag[anchor] = new Set();
  for (const id of ctx.registrationIds) bag.registration.add(id);
  for (const id of ctx.clerkIds) bag.clerk.add(id);
  for (const id of ctx.cfpIds) bag.cfp.add(id);
  for (const id of ctx.volunteerIds) bag.volunteer.add(id);
  return bag;
}
export function subjectCoverageContext(input: {
  subjectEmail: string;
  registrations: ReadonlyArray<{
    id: string;
    phone?: string | null;
    clerkUserId?: string | null;
  }>;
  cfpIds: readonly string[];
  volunteerProfiles: ReadonlyArray<{
    id: string;
    phone?: string | null;
    clerkUserId?: string | null;
  }>;
  clerkIds: readonly string[];
}): CoverageContext {
  const phones: string[] = [];
  const clerks = new Set(input.clerkIds);
  for (const reg of input.registrations) {
    if (reg.phone) phones.push(reg.phone);
    if (reg.clerkUserId) clerks.add(reg.clerkUserId);
  }
  for (const profile of input.volunteerProfiles) {
    if (profile.phone) phones.push(profile.phone);
    if (profile.clerkUserId) clerks.add(profile.clerkUserId);
  }
  return {
    subjectEmail: input.subjectEmail,
    registrationIds: input.registrations.map((reg) => reg.id),
    clerkIds: [...clerks],
    cfpIds: input.cfpIds,
    volunteerIds: input.volunteerProfiles.map((profile) => profile.id),
    phones,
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
function take(set: Set<string>, value: string): boolean {
  if (value.length === 0 || set.has(value)) return false;
  set.add(value);
  return true;
}
function addMailbox(bag: Bag, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const email = normalizeSubjectEmail(value);
  if (isAnonymizedEmail(email) || !isValidSubjectEmail(email)) return false;
  if (bag.emails.some((item) => normalizeSubjectEmail(item) === email)) return false;
  bag.emails.push(email);
  return true;
}
function remember(bag: Bag, spec: CoverageModel, row: Row): boolean {
  let grew = false;
  if (spec.delegate === 'crmContact') {
    if (take(bag.contact, row.id)) grew = true;
    if (take(bag.subject, row.id)) grew = true;
  }
  if (spec.delegate === 'supportChat' && take(bag.chat, row.id)) grew = true;
  if (spec.delegate === 'supportCase' && take(bag.case, row.id)) grew = true;
  if (typeof row.registrationId === 'string' && take(bag.registration, row.registrationId)) {
    grew = true;
  }
  if (typeof row.clerkUserId === 'string' && take(bag.clerk, row.clerkUserId)) grew = true;
  // Names are not identifiers. Harvesting one would erase a different person (#421).
  for (const key of ['phone', 'contactPhone', 'incomingPhone']) {
    if (typeof row[key] === 'string' && row[key].trim().length >= 5 && take(bag.phones, row[key])) {
      grew = true;
    }
  }
  // aliasAny is the subject's mailbox even when it is not the request address.
  // A plain alias column can name a different person and must not join the set.
  for (const [key, op] of Object.entries(spec.redact)) {
    if (op === 'aliasAny' && addMailbox(bag, row[key])) grew = true;
  }
  return grew;
}
function recordIds(bag: Bag): string[] {
  const ids: string[] = [];
  for (const anchor of ANCHORS) {
    for (const id of bag[anchor]) if (id.length > 0) ids.push(id);
  }
  return ids;
}
function actorLookupIds(bag: Bag): string[] {
  const ids = new Set<string>(bag.emails);
  for (const id of recordIds(bag)) ids.add(id);
  return [...ids];
}
function rowMatches(spec: CoverageModel, row: Row, bag: Bag): boolean {
  for (const field of spec.email ?? []) {
    if (emailValueMatches(row[field], bag.emails)) return true;
  }
  for (const field of spec.emailList ?? []) {
    const value = row[field];
    if (Array.isArray(value) && value.some((item) => emailValueMatches(item, bag.emails))) {
      return true;
    }
  }
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    if (typeof row[field] !== 'string' || !bag[anchor].has(row[field])) continue;
    if (kindField && kindValue && row[kindField] !== kindValue) continue;
    return true;
  }
  if (spec.actor && actorIsSubject(row.actorId, bag)) return true;
  if (spec.entity && typeof row.entityId === 'string' && row.entityId.length > 0) {
    return recordIds(bag).includes(row.entityId);
  }
  return false;
}
/** Audit and domain rows stay covered when the actor is the subject by an exact identifier. */
function actorIsSubject(actorId: unknown, bag: Bag): boolean {
  if (typeof actorId !== 'string' || actorId.length === 0) return false;
  if (bag.clerk.has(actorId)) return true;
  if (emailValueMatches(actorId, bag.emails)) return true;
  for (const anchor of ANCHORS) {
    if (bag[anchor].has(actorId)) return true;
  }
  return false;
}
async function readAll(
  del: Delegate,
  spec: CoverageModel,
  where: Record<string, unknown> | undefined,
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
      if (seen.has(row.id)) {
        throw new Error(`${spec.model} repeated id ${row.id}; refusing to continue`);
      }
      seen.add(row.id);
      rows.push(row);
    }
    if (page.length < PAGE) return rows;
    const last = page[page.length - 1];
    if (!last || last.id === cursor) {
      throw new Error(`${spec.model} cursor did not advance; refusing to continue`);
    }
    cursor = last.id;
  }
}
function whereFor(spec: CoverageModel, bag: Bag): Record<string, unknown> | null {
  const or: Record<string, unknown>[] = [];
  for (const field of spec.email ?? []) {
    for (const email of bag.emails) {
      or.push({ [field]: { equals: email, mode: 'insensitive' } });
    }
  }
  for (const field of spec.emailList ?? []) {
    for (const email of bag.emails) or.push({ [field]: { has: email } });
  }
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    const ids = [...bag[anchor]];
    if (ids.length === 0) continue;
    if (kindField && kindValue) or.push({ [field]: { in: ids }, [kindField]: kindValue });
    else or.push({ [field]: { in: ids } });
  }
  if (spec.actor) {
    const ids = actorLookupIds(bag);
    if (ids.length > 0) or.push({ actorId: { in: ids } });
  }
  if (spec.entity) {
    const ids = recordIds(bag);
    if (ids.length > 0) or.push({ entityId: { in: ids } });
  }
  return or.length === 0 ? null : { OR: or };
}
async function load(del: Delegate, spec: CoverageModel, bag: Bag): Promise<Row[]> {
  const where = whereFor(spec, bag);
  if (where === null) return [];
  const rows = await readAll(del, spec, where);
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
  del: Delegate,
  spec: CoverageModel,
  rows: readonly Row[],
  bag: Bag,
): Promise<number> {
  const groups = new Map<string, { ids: string[]; data: Record<string, unknown> }>();
  const subject = {
    subjectEmail: bag.subjectEmail,
    emails: bag.emails,
    phones: bag.phones,
    clerk: bag.clerk,
    ids: recordIds(bag),
  };
  for (const row of rows) {
    const data = nextData(spec, row, subject);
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
      where: { id: { in: group.ids } },
      data: group.data,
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
function passLimit(models: readonly CoverageModel[], requested: number | undefined): number {
  if (requested === undefined) return models.length + 1;
  if (!Number.isInteger(requested) || requested < 1) {
    throw new Error(
      'coverage discovery pass cap is not a positive integer; refusing to export or erase',
    );
  }
  return requested;
}
/**
 * Indexed identifier harvest. CONFIG models are skipped. DomainEvent and
 * AuditLog are selected by actorId / entityId, never by reading every row.
 */
async function discover(
  ready: ReturnType<typeof preflight>,
  bag: Bag,
  passCap: number,
  seen?: Map<string, Set<string>>,
): Promise<void> {
  for (let pass = 1; pass <= passCap; pass += 1) {
    let grew = false;
    for (const { spec, del } of ready) {
      const rows = await load(del, spec, bag);
      if (seen) {
        const ids = seen.get(spec.delegate) ?? new Set<string>();
        if (!seen.has(spec.delegate)) seen.set(spec.delegate, ids);
        for (const row of rows) ids.add(row.id);
      }
      for (const row of rows) {
        if (remember(bag, spec, row)) grew = true;
      }
    }
    if (!grew) return;
  }
  throw new Error(
    `coverage discovery did not finish within ${passCap} passes; refusing to export or erase`,
  );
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
    subjectEmail: harvest.subjectEmail, registrationIds: [], clerkIds: [],
    cfpIds: [], volunteerIds: [], phones: [],
  });
  bag.emails = [...harvest.emails];
  bag.phones = new Set(harvest.phones);
  for (const anchor of ANCHORS) bag[anchor] = new Set(harvest.anchors[anchor] ?? []);
  return bag;
}
function addExtra(bag: Bag, extra: CoverageWriteExtra | undefined) {
  if (!extra) return;
  for (const id of extra.registrationIds ?? []) bag.registration.add(id);
  for (const id of extra.clerkIds ?? []) bag.clerk.add(id);
  for (const id of extra.cfpIds ?? []) bag.cfp.add(id);
  for (const id of extra.volunteerIds ?? []) bag.volunteer.add(id);
  for (const phone of extra.phones ?? []) if (phone.trim().length >= 5) bag.phones.add(phone);
  for (const email of extra.emails ?? []) addMailbox(bag, email);
}
function unionCoverage(groups: readonly (readonly Row[])[]): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const group of groups) for (const row of group) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}
/** Indexed harvest of coverage row ids. Writes stay with the caller. */
export async function harvestSubjectCoverage(
  db: object, ctx: CoverageContext, options?: CoverageOptions,
): Promise<CoverageHarvest> {
  anonymizeEmail(ctx.subjectEmail);
  const models = subjectModels(modelsOf(options));
  const bag = bagFrom(ctx);
  const seen = new Map<string, Set<string>>();
  await discover(preflight(db, false, models), bag, passLimit(models, options?.passCap), seen);
  return snapshotHarvest(bag, seen);
}
/** Re-read harvested rows by id, union identifier matches, and write them. A retry clones the bag. */
export async function writeHarvestedCoverage(
  db: object, harvest: CoverageHarvest, extra?: CoverageWriteExtra, options?: CoverageOptions,
): Promise<number> {
  const models = subjectModels(modelsOf(options));
  const bag = bagFromHarvest(harvest);
  addExtra(bag, extra);
  let updated = 0;
  for (const spec of models) {
    const del = requireDelegate(db, spec.delegate, true);
    const ids = harvest.idsByDelegate[spec.delegate] ?? [];
    const byId = ids.length === 0 ? [] : await readAll(del, spec, { OR: [{ id: { in: ids } }] });
    const matched = byId.filter((row) => rowMatches(spec, row, bag));
    updated += await writeRows(del, spec, unionCoverage([matched, await load(del, spec, bag)]), bag);
  }
  return updated;
}
export async function eraseSubjectCoverage(
  db: object, ctx: CoverageContext, options?: CoverageOptions,
): Promise<number> {
  return writeHarvestedCoverage(db, await harvestSubjectCoverage(db, ctx, options), undefined, options);
}
export async function exportSubjectCoverage(
  db: object,
  ctx: CoverageContext,
  options?: CoverageOptions,
): Promise<Record<string, Row[]>> {
  anonymizeEmail(ctx.subjectEmail);
  const models = subjectModels(modelsOf(options));
  const ready = preflight(db, false, models);
  const bag = bagFrom(ctx);
  await discover(ready, bag, passLimit(models, options?.passCap));
  const subject = {
    emails: bag.emails,
    phones: [...bag.phones],
    ids: recordIds(bag),
  };
  const out: Record<string, Row[]> = {};
  for (const { spec, del } of ready) {
    const rows = await load(del, spec, bag);
    if (rows.length === 0) continue;
    out[spec.model] = rows.map((row) => projectExportedRow(spec, row, subject));
  }
  return out;
}
