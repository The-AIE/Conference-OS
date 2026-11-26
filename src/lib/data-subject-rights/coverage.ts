/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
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
import { NAME_PAIRS, nextData } from './redact';
import { REDACTED_NAME } from './subject';

const PAGE = 100;

export type CoverageContext = {
  subjectEmail: string;
  registrationIds: readonly string[];
  clerkIds: readonly string[];
  cfpIds: readonly string[];
  volunteerIds: readonly string[];
  names: readonly string[];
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
  names: Set<string>;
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

function usableName(value: string): boolean {
  const name = value.trim();
  return name.length >= 5 && name.includes(' ') && !name.includes(REDACTED_NAME);
}

function bagFrom(ctx: CoverageContext): Bag {
  const subjectEmail = normalizeSubjectEmail(ctx.subjectEmail);
  const bag = {
    subjectEmail,
    emails: subjectEmailLookupValues(subjectEmail),
    names: new Set(ctx.names.filter(usableName)),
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
    firstName?: string | null;
    lastName?: string | null;
    phone?: string | null;
    clerkUserId?: string | null;
  }>;
  cfpIds: readonly string[];
  volunteerProfiles: ReadonlyArray<{
    id: string;
    name?: string | null;
    phone?: string | null;
    clerkUserId?: string | null;
  }>;
  clerkIds: readonly string[];
}): CoverageContext {
  const names: string[] = [];
  const phones: string[] = [];
  const clerks = new Set(input.clerkIds);
  for (const reg of input.registrations) {
    if (reg.firstName && reg.lastName) names.push(`${reg.firstName} ${reg.lastName}`);
    if (reg.phone) phones.push(reg.phone);
    if (reg.clerkUserId) clerks.add(reg.clerkUserId);
  }
  for (const profile of input.volunteerProfiles) {
    if (profile.name) names.push(profile.name);
    if (profile.phone) phones.push(profile.phone);
    if (profile.clerkUserId) clerks.add(profile.clerkUserId);
  }
  return {
    subjectEmail: input.subjectEmail,
    registrationIds: input.registrations.map((reg) => reg.id),
    clerkIds: [...clerks],
    cfpIds: input.cfpIds,
    volunteerIds: input.volunteerProfiles.map((profile) => profile.id),
    names,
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
  for (const [left, right] of NAME_PAIRS) {
    if (typeof row[left] === 'string' && typeof row[right] === 'string') {
      const full = `${row[left]} ${row[right]}`;
      if (usableName(full) && take(bag.names, full)) grew = true;
    }
  }
  for (const key of ['name', 'contactName', 'attendeeName', 'visitorName']) {
    if (typeof row[key] === 'string' && usableName(row[key]) && take(bag.names, row[key])) {
      grew = true;
    }
  }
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

function emailHit(value: unknown, emails: readonly string[]): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = normalizeSubjectEmail(value);
  return emails.some((email) => normalizeSubjectEmail(email) === normalized);
}

function rowMatches(spec: CoverageModel, row: Row, bag: Bag): boolean {
  for (const field of spec.email ?? []) {
    if (emailHit(row[field], bag.emails)) return true;
  }
  for (const field of spec.emailList ?? []) {
    const value = row[field];
    if (Array.isArray(value) && value.some((item) => emailHit(item, bag.emails))) return true;
  }
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    if (typeof row[field] !== 'string' || !bag[anchor].has(row[field])) continue;
    if (kindField && kindValue && row[kindField] !== kindValue) continue;
    return true;
  }
  if (!spec.scan) return false;
  const blob = JSON.stringify(
    Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'id')),
  ).toLowerCase();
  if (bag.emails.some((email) => blob.includes(email.toLowerCase()))) return true;
  if ([...bag.phones].some((phone) => blob.includes(phone.toLowerCase()))) return true;
  for (const anchor of ANCHORS) {
    for (const id of bag[anchor]) {
      if (id !== row.id && blob.includes(id.toLowerCase())) return true;
    }
  }
  return typeof row.actorId === 'string' && bag.clerk.has(row.actorId);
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

function whereFor(spec: CoverageModel, bag: Bag): Record<string, unknown> | null | undefined {
  if (spec.scan) return undefined;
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
  return or.length === 0 ? null : { OR: or };
}

async function load(del: Delegate, spec: CoverageModel, bag: Bag): Promise<Row[]> {
  const where = whereFor(spec, bag);
  if (where === null) return [];
  const rows = await readAll(del, spec, where);
  if (spec.scan) return rows.filter((row) => rowMatches(spec, row, bag));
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
  for (const row of rows) {
    const data = nextData(spec, row, bag);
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
 * Read every model until a full pass adds no identifier. Order does not
 * change the set. A pass that still grows on the last allowed iteration
 * fails the request. This function does not write.
 */
async function discover(
  ready: ReturnType<typeof preflight>,
  bag: Bag,
  passCap: number,
): Promise<void> {
  for (let pass = 1; pass <= passCap; pass += 1) {
    let grew = false;
    for (const { spec, del } of ready) {
      const rows = await load(del, spec, bag);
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

export async function eraseSubjectCoverage(
  db: object,
  ctx: CoverageContext,
  options?: CoverageOptions,
): Promise<number> {
  const models = modelsOf(options);
  const ready = preflight(db, true, models);
  const bag = bagFrom(ctx);
  await discover(ready, bag, passLimit(models, options?.passCap));
  let updated = 0;
  for (const { spec, del } of ready) {
    const rows = await load(del, spec, bag);
    updated += await writeRows(del, spec, rows, bag);
  }
  return updated;
}

export async function exportSubjectCoverage(
  db: object,
  ctx: CoverageContext,
  options?: CoverageOptions,
): Promise<Record<string, Row[]>> {
  const models = modelsOf(options);
  const ready = preflight(db, false, models);
  const bag = bagFrom(ctx);
  await discover(ready, bag, passLimit(models, options?.passCap));
  const out: Record<string, Row[]> = {};
  for (const { spec, del } of ready) {
    const rows = await load(del, spec, bag);
    if (rows.length > 0) out[spec.model] = rows;
  }
  return out;
}
