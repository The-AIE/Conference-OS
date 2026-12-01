/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';
import * as aliasHelpers from '../../src/lib/data-subject-rights/alias';
import { anonymizeEmail, legacyAnonymizeEmail, volunteerErasedAlias } from '../../src/lib/data-subject-rights/alias';

import { harvestSubjectCoverage, subjectCoverageContext, type CoverageContext } from '../../src/lib/data-subject-rights/coverage';
import { COVERAGE_MODELS, REMOVED_LINKED_MODELS, ORGANIZATION_RECORD_MODELS, type CoverageModel } from '../../src/lib/data-subject-rights/coverage-models';
import { ERASE_MODELS, PII_EXEMPTIONS } from '../../src/lib/data-subject-rights/inventory';
import { PHONE_COLUMNS, phoneValueMatches, subjectPhoneDigits, findIdsByPhone } from '../../src/lib/data-subject-rights/phone-lookup';
import { EMAIL_COLUMNS } from '../../src/lib/data-subject-rights/email-lookup';

const ADA = 'ada@example.com';
const GRACE = 'grace@example.com';

const ANCHOR: Record<string, string> = {
  registration: 'anchor_registration', clerk: 'anchor_clerk', contact: 'anchor_contact', cfp: 'anchor_cfp', volunteer: 'anchor_volunteer', chat: 'anchor_chat', case: 'anchor_case',
  subject: 'anchor_contact',
};

const CTX: CoverageContext = {
  subjectEmail: ADA, registrationIds: [ANCHOR.registration!], clerkIds: [ANCHOR.clerk!], cfpIds: [ANCHOR.cfp!], volunteerIds: [ANCHOR.volunteer!], phones: ['15551212'],
};

type Row = Record<string, unknown> & { id: string };

function clauseMatches(row: Row, clause: Record<string, unknown>): boolean {
  return Object.entries(clause).every(([key, spec]) => {
    const value = row[key];
    if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
      const check = spec as { equals?: unknown; in?: string[]; has?: unknown; startsWith?: string };
      if ('equals' in check) {
        return typeof value === 'string' && value.toLowerCase() === String(check.equals).toLowerCase();
      }
      if ('in' in check) return typeof value === 'string' && (check.in ?? []).includes(value);
      if ('startsWith' in check) return typeof value === 'string' && value.toLowerCase().startsWith(String(check.startsWith).toLowerCase());
      if ('has' in check) return Array.isArray(value) && value.includes(check.has);
      return false;
    }
    return value === spec;
  });
}

function whereMatches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== 'object') return false;
  const record = where as { AND?: unknown[]; OR?: Array<Record<string, unknown>> };
  if (Array.isArray(record.AND)) return record.AND.every((clause) => whereMatches(row, clause));
  if (Array.isArray(record.OR)) return record.OR.some((clause) => clauseMatches(row, clause));
  return clauseMatches(row, record as Record<string, unknown>);
}

function page(rows: Row[], args: { where?: unknown; take?: number; cursor?: { id?: string }; skip?: number }) {
  let matched = rows;
  if (args.where) matched = rows.filter((row) => whereMatches(row, args.where));
  matched = [...matched].sort((a, b) => a.id.localeCompare(b.id));
  if (args.cursor?.id) {
    const index = matched.findIndex((row) => row.id === args.cursor?.id);
    matched = matched.slice(index);
  }
  matched = matched.slice(args.skip ?? 0);
  return matched.slice(0, args.take ?? matched.length);
}

function dbFor(seed: Record<string, Row[]>) {
  const tables = new Map<string, Row[]>();
  const calls = new Map<string, number>();
  for (const spec of COVERAGE_MODELS) {
    tables.set(spec.delegate, (seed[spec.delegate] ?? []).map((row) => ({ ...row })));
  }
  const db: Record<string, unknown> = {};
  for (const [name, rows] of tables) {
    db[name] = {
      findMany: async (args: { where?: unknown; take?: number; cursor?: { id?: string } }) => {
        calls.set(name, (calls.get(name) ?? 0) + 1);
        return page(rows, args);
      },
    };
  }
  db.$queryRaw = async (query: { sql: string; values: Array<string | string[]> }) => {
    const table = /FROM "([^"]+)"/.exec(query.sql)?.[1];
    const spec = COVERAGE_MODELS.find((item) => item.model === table)!;
    const rows = tables.get(spec.delegate) ?? [];
    const column = /(?:lower|regexp_replace)\("([^"]+)"/.exec(query.sql)?.[1];
    const values = query.values[0]!;
    return rows.filter((row) => {
      if (query.sql.includes(' @> ')) return ['data_subject.erasure', 'data_subject.export', 'data_subject.watchdog_failed', 'data_subject.erasure_verified'].includes(String(row.action ?? row.name)) && JSON.stringify(row).toLowerCase().includes(String(values));
      const value = String(row[column ?? ''] ?? '');
      if (typeof values === 'string') return value.toLowerCase() >= values && value.toLowerCase() < String(query.values[1]);
      return values.includes(query.sql.includes('regexp_replace') ? value.replace(/[^0-9]/g, '') : value.toLowerCase());
    }).map((row) => ({ id: row.id }));
  };
  return { db, tables, calls };
}

function fill(spec: CoverageModel, who: 'ada' | 'grace'): Row {
  const email = who === 'ada' ? ADA : GRACE;
  const row: Row = { id: `${spec.delegate}_${who}` };
  for (const field of spec.email ?? []) row[field] = email;
  for (const field of spec.emailList ?? []) row[field] = [email, 'other@example.com'];
  for (const [field, anchor, kindField, kindValue] of spec.id ?? []) {
    row[field] = who === 'ada' ? ANCHOR[anchor] : `other_${anchor}`;
    if (kindField && kindValue) row[kindField] = kindValue;
  }
  for (const [key, op] of Object.entries(spec.redact)) {
    if (row[key] !== undefined) continue;
    if (key === 'actorId') {
      row[key] = who === 'ada' ? ANCHOR.clerk : 'other_clerk';
      continue;
    }
    if (op === 'aliasAny' || op === 'aliasRow') row[key] = email;
    else if (op === 'name') row[key] = who === 'ada' ? 'Ada Lovelace' : 'Grace Hopper';
    else if (op === 'text') row[key] = who === 'ada' ? 'notes about Ada' : 'notes about Grace';
    else if (op === 'null' || op === 'token') row[key] = `live-${who}`;
    else if (op === 'empty') row[key] = ['tag'];
    else if (op === 'off') row[key] = true;
    else if (op === 'json') row[key] = { email, note: who === 'ada' ? 'Ada Lovelace' : 'Grace Hopper' };
    else if (op === 'alias') row[key] = email;
    else if (op === 'emails') row[key] = [email, 'other@example.com'];
  }
  return row;
}

function parents(spec: CoverageModel): Record<string, Row[]> {
  const anchors = new Set((spec.id ?? []).map(([, anchor]) => anchor));
  const extra: Record<string, Row[]> = {};
  if ((anchors.has('contact') || anchors.has('subject')) && spec.delegate !== 'crmContact') {
    extra.crmContact = [
      {
        id: ANCHOR.contact!, email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
      },
    ];
  }
  if (anchors.has('chat') && spec.delegate !== 'supportChat') {
    extra.supportChat = [{ id: ANCHOR.chat!, visitorEmail: ADA, visitorName: 'Ada Lovelace' }];
  }
  if (anchors.has('case') && spec.delegate !== 'supportCase') {
    extra.supportCase = [
      {
        id: ANCHOR.case!, fromEmail: ADA, fromName: 'Ada Lovelace', subject: 'hello', csatComment: null,
      },
    ];
  }
  return extra;
}

/**
 * Multi-party container foreign keys. An id selector whose field is one of
 * these matches every participant on that container. Owner and author keys
 * (authorClerkId, authorId, fromEmail, registrationId, clerkUserId, contactId,
 * submissionId) are not in this list. chatId is not in this list: SupportChat
 * has one visitorEmail, and that chat id is the visitor's own record.
 * A field that only adds a prefix (supportCaseId) is the same key.
 */
const SHARED_CONTAINER_FIELDS = [
  'caseId',
  'threadId',
  'conversationId',
  'groupOrderId',
  'broadcastId',
] as const;

function sharedContainerOnlyField(field: string): string | null {
  for (const name of SHARED_CONTAINER_FIELDS) {
    if (field === name) return name;
    const suffix = name.charAt(0).toUpperCase() + name.slice(1);
    if (field.length > name.length && field.endsWith(suffix)) return name;
  }
  return null;
}

function sharedContainerOnlySelector(spec: CoverageModel): string | null {
  for (const [field] of spec.id ?? []) {
    const hit = sharedContainerOnlyField(field);
    if (hit) return `${field} matches ${hit}`;
  }
  return null;
}

/**
 * Selecting the other person and then clearing shared content deletes their copy.
 * toEmails still must not select a message someone else wrote. toRegistrationId
 * may select a shared AttendeeMessage only when erasure does not clear the body.
 */
const OTHER_PARTICIPANT_EMAILS = ['toEmails'] as const;

function clearsSharedBody(spec: CoverageModel): boolean {
  return ['body', 'bodyText', 'content', ...(spec.shared ? ['subject', 'title'] : [])].some((field) => spec.redact[field] === 'text');
}

function otherParticipantSelector(spec: CoverageModel): string | null {
  for (const [field] of spec.id ?? []) {
    if (field === 'toRegistrationId' && clearsSharedBody(spec)) {
      return `${field} clears shared body`;
    }
  }
  for (const field of spec.emailList ?? []) {
    if ((OTHER_PARTICIPANT_EMAILS as readonly string[]).includes(field)) {
      return `${field} matches ${field}`;
    }
  }
  return null;
}

describe('coverage catalog shared-container selectors', () => {
  it('fails if a selector uses only a shared-container foreign key', () => {
    expect([...SHARED_CONTAINER_FIELDS]).toEqual([
      'caseId',
      'threadId',
      'conversationId',
      'groupOrderId',
      'broadcastId',
    ]);
    const checked = SHARED_CONTAINER_FIELDS.join(', ');
    for (const field of SHARED_CONTAINER_FIELDS) {
      expect(
        sharedContainerOnlySelector({
          delegate: 'example', model: 'Example', ownership: 'owned', id: [[field, 'case']], redact: {}, exportFields: ['id'],
        }),
        field,
      ).toBe(`${field} matches ${field}`);
    }
    expect(
      sharedContainerOnlySelector({
        delegate: 'example', model: 'Example', ownership: 'owned', id: [['supportCaseId', 'case']], redact: {}, exportFields: ['id'],
      }),
    ).toBe('supportCaseId matches caseId');
    expect(
      sharedContainerOnlySelector({
        delegate: 'supportCaseNote', model: 'SupportCaseNote', ownership: 'owned', email: ['fromEmail'], id: [['authorClerkId', 'clerk']], redact: {}, exportFields: ['id'],
      }),
    ).toBeNull();
    for (const spec of COVERAGE_MODELS) {
      expect(sharedContainerOnlySelector(spec), `${spec.model} checked ${checked}`).toBeNull();
    }
  });

  it('fails if a selector clears another participant\'s shared body', () => {
    expect([...OTHER_PARTICIPANT_EMAILS]).toEqual(['toEmails']);
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage', model: 'AttendeeMessage', ownership: 'owned', id: [['toRegistrationId', 'registration']], redact: { body: 'text' }, exportFields: ['id'],
      }),
    ).toBe('toRegistrationId clears shared body');
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage', model: 'AttendeeMessage', ownership: 'owned', id: [['toRegistrationId', 'registration']], redact: {}, exportFields: ['id'],
      }),
    ).toBeNull();
    expect(
      otherParticipantSelector({
        delegate: 'supportCaseMessage', model: 'SupportCaseMessage', ownership: 'owned', emailList: ['toEmails'], redact: {}, exportFields: ['id'],
      }),
    ).toBe('toEmails matches toEmails');
    expect(
      otherParticipantSelector({
        delegate: 'attendeeMessage', model: 'AttendeeMessage', ownership: 'owned', id: [['fromRegistrationId', 'registration']], redact: {}, exportFields: ['id'],
      }),
    ).toBeNull();
    expect(COVERAGE_MODELS.some((spec) => spec.model === 'AttendeeMessage')).toBe(false);
    for (const spec of COVERAGE_MODELS) {
      expect(otherParticipantSelector(spec), spec.model).toBeNull();
    }
  });
});

const SUBJECT_IDENTIFIER_FIELDS = new Set(['clerkUserId', 'authorClerkId']);

function relationScalars(schema: string): Set<string> {
  const names = new Set<string>();
  for (const match of schema.matchAll(/fields:\s*\[([^\]]+)\]/g)) {
    for (const part of match[1]!.split(',')) {
      const name = part.trim().replace(/['"]/g, '');
      if (name.length > 0) names.add(name);
    }
  }
  return names;
}

/** A non-clerk id selector is a foreign key. Clerk ids are the subject's own identifier. */
function foreignKeyProblem(spec: CoverageModel, relations: ReadonlySet<string>): string | null {
  if (spec.ownership !== 'owned') return `${spec.model} is not marked owned`;
  for (const [field, anchor] of spec.id ?? []) {
    const foreignKey =
      anchor !== 'clerk' || (relations.has(field) && !SUBJECT_IDENTIFIER_FIELDS.has(field));
    if (!foreignKey) continue;
    const why = spec.ownershipJustification ?? '';
    if (!why.includes(field)) {
      return `${spec.model} selects ${field} without naming it in the ownership justification`;
    }
    if (!/subject/i.test(why)) return `${spec.model} justification does not name the subject`;
    if (why.length <= 40) return `${spec.model} justification is too short`;
    if (/todo|later|out-of-scope|tbd|fixme/i.test(why)) return `${spec.model} justification is a placeholder`;
  }
  return null;
}

describe('coverage catalog ownership', () => {
  const schemaPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../prisma/schema.prisma');
  const relations = relationScalars(readFileSync(schemaPath, 'utf8'));

  it('fails when a foreign-key selector has no owned justification', () => {
    expect(relations.has('registrationId')).toBe(true);
    const bare: CoverageModel = {
      delegate: 'example', model: 'Example', ownership: 'owned', id: [['registrationId', 'registration']], redact: {}, exportFields: ['id'],
    };
    expect(foreignKeyProblem(bare, relations)).toMatch(/registrationId/);
    expect(
      foreignKeyProblem(
        {
          ...bare,
          ownershipJustification:
            "registrationId is the subject's own Registration; the row is that person's record and names no other person.",
        },
        relations,
      ),
    ).toBeNull();
  });

  it('requires an owned justification for every foreign-key selector', () => {
    const config = COVERAGE_MODELS.filter((spec) => spec.ownership === 'config');
    expect(config.map((spec) => spec.model).sort()).toEqual([
      'Event',
      'Organization',
      'QueueRoutingRule',
    ]);
    for (const spec of COVERAGE_MODELS) {
      if (spec.ownership === 'config') {
        expect(foreignKeyProblem({ ...spec, ownership: 'owned' }, relations), spec.model).toBeNull();
        continue;
      }
      expect(spec.ownership, spec.model).toBe('owned');
      expect(foreignKeyProblem(spec, relations), spec.model).toBeNull();
    }
  });

  it('lists every linked model on the coverage exemption list', () => {
    const linked = Object.entries(PII_EXEMPTIONS)
      .filter(([, reason]) => reason.includes('linked/multi-person row — #421'))
      .map(([name]) => name)
      .sort();
    expect([...REMOVED_LINKED_MODELS].sort()).toEqual(linked);
    for (const name of REMOVED_LINKED_MODELS) {
      const reason = PII_EXEMPTIONS[name] ?? '';
      expect(reason, name).toContain('linked/multi-person row — #421');
      expect(reason.length, name).toBeGreaterThanOrEqual(40);
      expect(COVERAGE_MODELS.filter((spec) => spec.model === name).every((spec) => spec.ownedColumns && spec.ownedColumns.length > 0), name).toBe(true);
      expect((ERASE_MODELS as readonly string[]).includes(name), name).toBe(false);
    }
  });
});

  it('has an allowlisted column and a lower() index for every email field discovery reads', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../prisma/migrations');
    const migration = readdirSync(root).filter((name) => name.includes('_dsar_lower_email_indexes'))
      .map((name) => readFileSync(resolve(root, name, 'migration.sql'), 'utf8')).join('\n');
    const columns = EMAIL_COLUMNS as Record<string, readonly string[]>;
    for (const spec of COVERAGE_MODELS) {
      if (spec.ownership === 'config') continue;
      for (const field of spec.email ?? []) expect(columns[spec.model], `${spec.model}.${field}`).toContain(field);
    }
    for (const [table, fields] of Object.entries(columns)) {
      for (const field of fields) {
        expect(migration, `${table}.${field}`).toContain(`ON "${table}" (lower("${field}"));`);
      }
    }
  });

const ADDED_SELECTORS = [
  ['broadcastRecipient', 'phone', 'phone'],
  ['commPreference', 'phone', 'phone'], ['commPreference', 'clerkUserId', 'clerk'],
  ['volunteerSignup', 'phone', 'phone'], ['volunteerSignup', 'clerkUserId', 'clerk'],
  ['cfpReviewer', 'clerkUserId', 'clerk'],
  ['speakerApplicant', 'clerkUserId', 'clerk'],
  ['crmContact', 'phone', 'phone'],
  ['bugReport', 'reporterClerkId', 'clerk'], ['pushSubscription', 'clerkUserId', 'clerk'],
  ['eventMember', 'userId', 'clerk'], ['ceProgramRole', 'clerkUserId', 'clerk'],
  ['partnerOnboardingInvite', 'clerkUserId', 'clerk'],
] as const;
describe.each(ADDED_SELECTORS)('owned selector %s.%s (%s)', (delegate, field, kind) => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === delegate)!;
  function seed() {
    const own = { ...fill(spec, 'grace'), id: 'own', [field]: kind === 'phone' ? '+1 (555) 1212' : ANCHOR.clerk };
    const other = { ...fill(spec, 'grace'), id: 'other', [field]: kind === 'phone' ? '+15559999' : 'another_user' };
    const fixture = dbFor({ [delegate]: [own, other] });
    fixture.db.$queryRaw = async (query: { sql: string; values: Array<string | string[]> }) => {
      const table = /FROM "([^"]+)"/.exec(query.sql)?.[1];
      const column = /(?:lower|regexp_replace)\("([^"]+)"/.exec(query.sql)?.[1];
      const model = COVERAGE_MODELS.find((item) => item.model === table);
      const values = query.values[0] ?? [];
      return (fixture.tables.get(model?.delegate ?? '') ?? []).filter((row) => {
        const value = String(row[column ?? ''] ?? '');
        if (typeof values === 'string') {
          const upper = query.values[1];
          return typeof upper === 'string' && value.toLowerCase() >= values && value.toLowerCase() < upper;
        }
        return values.includes(query.sql.includes('regexp_replace') ? value.replace(/[^0-9]/g, '') : value.toLowerCase());
      }).map((row) => ({ id: row.id }));
    };
    return { own, other, ...fixture };
  }
  it('discovers only the matching subject without changing either row', async () => {
    const { db, tables, own, other } = seed();
    const before = structuredClone([own, other]);
    const harvest = await harvestSubjectCoverage(db, CTX);
    expect(harvest.idsByDelegate[delegate]).toEqual(['own']);
    expect(tables.get(delegate)).toEqual(before);
  });
});

describe('read-only subject discovery', () => {
  it('finds each owned model and leaves config and neighbors alone', async () => {
    for (const spec of COVERAGE_MODELS.filter((item) => item.ownership === 'owned')) {
      const own = fill(spec, 'ada');
      const other = fill(spec, 'grace');
      const { db, tables, calls } = dbFor({ ...parents(spec), [spec.delegate]: [own, other] });
      const before = structuredClone([own, other]);
      const harvest = await harvestSubjectCoverage(db, CTX);
      expect(harvest.idsByDelegate[spec.delegate], spec.model).toEqual([own.id]);
      expect(tables.get(spec.delegate), spec.model).toEqual(before);
      for (const config of COVERAGE_MODELS.filter((item) => item.ownership === 'config')) {
        expect(calls.has(config.delegate), config.model).toBe(false);
      }
    }
  });

  it('normalizes fixed inputs without learning identities from matched rows', async () => {
    const ctx = subjectCoverageContext({ subjectEmail: ADA, clerkIds: ['verified', 'verified', ''], phones: ['+15551212'] });
    expect(ctx.clerkIds).toEqual(['verified']);
    expect(ctx.phones).toEqual(['15551212']);
    const { db } = dbFor({
      crmContact: [{ id: 'contact', email: ADA, phone: '+15559999' }],
      eventMember: [{ id: 'member', email: ADA, userId: 'unverified' }],
      userProfile: [{ id: 'foreign', clerkUserId: 'unverified' }],
      broadcastRecipient: [{ id: 'foreign-phone', email: GRACE, phone: '+15559999' }],
      crmContactEnrichment: [{ id: 'own-enrichment', contactId: 'contact' }],
    });
    const harvest = await harvestSubjectCoverage(db, ctx);
    expect(harvest.anchors.clerk).toEqual(['verified']);
    expect(harvest.phones).toEqual(['15551212']);
    expect(harvest.idsByDelegate.userProfile).toEqual([]);
    expect(harvest.idsByDelegate.broadcastRecipient).toEqual([]);
    expect(harvest.idsByDelegate.crmContactEnrichment).toEqual(['own-enrichment']);
    const reversed = await harvestSubjectCoverage(db, ctx, { models: [...COVERAGE_MODELS].reverse() });
    expect(reversed.idsByDelegate).toEqual(harvest.idsByDelegate);
  });

  it('paginates subject rows and rejects a delegate that repeats a page', async () => {
    const spec = COVERAGE_MODELS.find((item) => item.delegate === 'newsletterSubscriber')!;
    const rows = Array.from({ length: 205 }, (_, i) => ({ id: String(i).padStart(3, '0'), email: ADA }));
    const { db, calls } = dbFor({ newsletterSubscriber: rows });
    const harvest = await harvestSubjectCoverage(db, CTX, { models: [spec] });
    expect(harvest.idsByDelegate.newsletterSubscriber).toEqual(rows.map((row) => row.id));
    expect(calls.get('newsletterSubscriber')).toBe(3);
    db.newsletterSubscriber = { findMany: async () => rows.slice(0, 100) };
    await expect(harvestSubjectCoverage(db, CTX, { models: [spec] })).rejects.toThrow(/repeated id/);
  });

  it('fails closed on missing delegates, malformed results, and foreign rows', async () => {
    const spec = COVERAGE_MODELS.find((item) => item.delegate === 'newsletterSubscriber')!;
    await expect(harvestSubjectCoverage({}, CTX, { models: [spec] })).rejects.toThrow(/cannot read/);
    for (const result of [null, [{ email: ADA }], [{ id: 'foreign', email: GRACE }]]) {
      const db = { newsletterSubscriber: { findMany: async () => result } };
      await expect(harvestSubjectCoverage(db, CTX, { models: [spec] })).rejects.toThrow(/not return a list|has no id|not this subject/);
    }
  });

  it('uses exact actor identifiers and only scans matching legacy process receipts', async () => {
    const spec = COVERAGE_MODELS.find((item) => item.delegate === 'auditLog')!;
    const { db } = dbFor({ auditLog: [
      { id: 'actor', actorId: ANCHOR.clerk, action: 'edit', diff: {} },
      { id: 'foreign', actorId: 'staff', entityId: ANCHOR.clerk, action: 'edit', diff: { email: ADA } },
      { id: 'receipt', actorId: 'staff', action: 'data_subject.export', diff: { email: ADA } },
      { id: 'other-receipt', actorId: 'staff', action: 'data_subject.export', diff: { email: GRACE } },
    ] });
    const harvest = await harvestSubjectCoverage(db, CTX, { models: [spec] });
    expect(harvest.idsByDelegate.auditLog).toEqual(['actor', 'receipt']);
  });
});

it('preserves all shared case content, including subject and title', () => {
  const spec = COVERAGE_MODELS.find((item) => item.model === 'SupportCase')!;
  expect(clearsSharedBody(spec)).toBe(false);
  for (const shared of COVERAGE_MODELS.filter((item) => item.shared)) expect(clearsSharedBody(shared), shared.model).toBe(false);
  expect(Object.keys(spec.redact).sort()).toEqual(['csatComment', 'csatToken', 'fromEmail', 'fromName']);
  for (const field of ['subject', 'title']) expect(clearsSharedBody({ ...spec, redact: { [field]: 'text' } })).toBe(true);
});
it('never treats company records as owned', () => {
  for (const name of ORGANIZATION_RECORD_MODELS) {
    expect(COVERAGE_MODELS.find((spec) => spec.model === name)?.ownership, name).not.toBe('owned');
    expect((ERASE_MODELS as readonly string[]).includes(name), name).toBe(false);
    expect(PII_EXEMPTIONS[name] ?? COVERAGE_MODELS.find((spec) => spec.model === name)?.ownership, name).toBeTruthy();
  }
});
it('does not seed dependent CRM ownership from a phone alone', async () => {
  const { db } = dbFor({
    crmContact: [{ id: 'phone-contact', email: GRACE, phone: CTX.phones[0] }],
    crmContactEnrichment: [{ id: 'enrichment', contactId: 'phone-contact' }],
    crmContactLink: [{ id: 'link', contactId: 'phone-contact' }],
  });
  const result = await harvestSubjectCoverage(db, CTX);
  expect(result.idsByDelegate.crmContact).toEqual(['phone-contact']);
  expect(result.anchors.contact).toEqual([]);
  expect(result.idsByDelegate.crmContactEnrichment).toEqual([]);
  expect(result.idsByDelegate.crmContactLink).toEqual([]);
});
it('reports the same CRM observation used to seed dependent rows', async () => {
  const { db } = dbFor({ crmContact: [{ id: 'contact', email: ADA }], crmContactEnrichment: [{ id: 'enrichment', contactId: 'contact' }] });
  let reads = 0;
  db.crmContact = { findMany: async () => ++reads === 1 ? [{ id: 'contact', email: ADA }] : [] };
  const result = await harvestSubjectCoverage(db, CTX);
  expect(result.idsByDelegate.crmContactEnrichment).toEqual(['enrichment']);
  expect(result.idsByDelegate.crmContact).toEqual(['contact']);
});
it.each(['', '+1', '(1) 2', '1-23', '12 34', '+12-345', '+12-3456'])(
  'rejects each phone below seven digits independently: %s', phone => {
    expect(() => subjectCoverageContext({ subjectEmail: ADA, phones: [phone] })).toThrow(/phone.*seven digits/i);
  },
);
it('accepts the seven-digit phone boundary', () => {
  expect(subjectCoverageContext({ subjectEmail: ADA, phones: ['+1 (234) 567'] }).phones).toEqual(['1234567']);
});
it('models Prisma cursor inclusion and skip separately', () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  expect(page(rows, { cursor: { id: 'a' } })).toEqual(rows);
  expect(page(rows, { cursor: { id: 'a' }, skip: 1 })).toEqual([{ id: 'b' }]);
});

it('canonicalizes + and 00 international phone forms in both directions for every phone table', async () => {
  expect(subjectPhoneDigits('00 12 3456')).toBeNull();
  expect(phoneValueMatches('0044 20 7946 0958', ['+44 20 7946 0958'])).toBe(true);
  expect(phoneValueMatches('+44 20 7946 0958', ['0044 20 7946 0958'])).toBe(true);
  expect(phoneValueMatches('+44 20 7946 0959', ['0044 20 7946 0958'])).toBe(false);
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) {
    await findIdsByPhone({ $queryRaw: async (query: { sql: string; values: unknown[] }) => {
      expect(query.sql).toContain(`regexp_replace("${columns[0]}", '[^0-9]', '', 'g') = ANY`);
      expect(query.values[0]).toEqual(['442079460958', '00442079460958']);
      return [];
    } }, table as keyof typeof PHONE_COLUMNS, columns[0], ['0044 20 7946 0958']);
  }
});
// Exact missing-index debt; #556 remains a separate schema change.
const DEFERRED_OWNERSHIP_INDEXES = new Set(["BroadcastRecipient.registrationId", "EulaAcceptance.acceptedByClerkId"]);
function assertSelectorIndex(sql: string, model: string, field: string) {
  if (DEFERRED_OWNERSHIP_INDEXES.has(`${model}.${field}`)) return;
  expect(sql, `${model}.${field}`).toMatch(new RegExp(`ON "${model}"\\s*\\("${field}"(?:,|\\))`));
}
it('permits only the exact deferred copied-identity index debt', () => {
  expect([...DEFERRED_OWNERSHIP_INDEXES]).toEqual(["BroadcastRecipient.registrationId", "EulaAcceptance.acceptedByClerkId"]);
  for (const [model, field] of [["BroadcastRecipient", "email"], ["EulaAcceptance", "id"], ["SessionSignup", "registrationId"]]) {
    expect(() => assertSelectorIndex("", model, field)).toThrow();
  }
});
it('backs every non-email selector with a leading index column or exact phone expression', () => {
  const root = resolve('prisma/migrations');
  const sql = readdirSync(root).filter((name) => /^\d/.test(name)).map((name) => readFileSync(resolve(root, name, 'migration.sql'), 'utf8')).join('\n');
  for (const spec of COVERAGE_MODELS.filter((item) => item.ownership === 'owned')) {
    for (const field of spec.phone ?? []) expect((PHONE_COLUMNS as Record<string, readonly string[]>)[spec.model], `${spec.model}.${field}`).toContain(field);
    const fields = [...(spec.id ?? []).map(([field]) => field), ...(spec.actor ? ['actorId'] : [])];
    for (const field of fields) {
      assertSelectorIndex(sql, spec.model, field);
    }
  }
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) for (const column of columns) {
    expect(sql, `${table}.${column}`).toContain(`ON "${table}" (regexp_replace("${column}", '[^0-9]', '', 'g'));`);
  }
});

it('scopes primary-speaker data to the verified Clerk id, never to the shared session', async () => {
  const own = { id: 'ada-session', speakerClerkUserId: ANCHOR.clerk, speakerName: 'Ada', speakerBio: 'Ada bio', title: 'Shared talk', description: 'Other speakers too' };
  const other = { ...own, id: 'grace-session', speakerClerkUserId: 'user_grace' };
  const unlinked = { ...own, id: 'unlinked-session', speakerClerkUserId: null };
  const { db, tables } = dbFor({ session: [own, other, unlinked] });
  const harvest = await harvestSubjectCoverage(db, CTX);
  expect(harvest.idsByDelegate.session).toEqual(['ada-session']);
  expect(tables.get('session')).toEqual([own, other, unlinked]);
  const spec = COVERAGE_MODELS.find((item) => item.model === 'Session')!;
  expect(PII_EXEMPTIONS.Session).toContain('linked/multi-person');
  expect(spec.exportFields).toEqual(['speakerName', 'speakerTitle', 'speakerCompany', 'speakerBio', 'speakerPhoto', 'speakerXHandle', 'speakerLinkedin']);
  expect(spec.redact).toEqual(Object.fromEntries([...spec.exportFields, 'speakerClerkUserId'].map((field) => [field, 'null'])));
  expect((await harvestSubjectCoverage(db, { ...CTX, clerkIds: [] })).idsByDelegate.session).toEqual([]);
});
it('covers requester feedback and revokes its capability without including shared case content', async () => {
  const own = { id: 'own-case', fromEmail: ADA, csatComment: 'My feedback', csatScore: 4, subject: 'Shared subject' };
  const other = { ...own, id: 'other-case', fromEmail: GRACE };
  const { db } = dbFor({ supportCase: [own, other] });
  expect((await harvestSubjectCoverage(db, CTX)).idsByDelegate.supportCase).toEqual(['own-case']);
  const spec = COVERAGE_MODELS.find((item) => item.model === 'SupportCase')!;
  expect(spec.redact.csatComment).toBe('text');
  expect(spec.redact.csatToken).toBe('token');
  expect(spec.exportFields).toContain('csatComment');
  expect(spec.exportFields).toContain('csatScore');
  expect(spec.exportFields).not.toContain('csatToken');
  expect(spec.exportFields).not.toContain('subject');
});

it.each([
  ['DirectoryConnection', 'directoryConnection', 'fromRegistrationId', 'toRegistrationId', ['source', 'createdAt']],
  ['MessageBlock', 'messageBlock', 'blockerRegistrationId', 'blockedRegistrationId', ['createdAt']],
] as const)('exports only the initiating subject side of linked %s', async (model, delegate, ownKey, peerKey, fields) => {
  const own = { id: 'own-edge', [ownKey]: ANCHOR.registration, [peerKey]: 'peer', source: 'qr', createdAt: '2026-01-01' };
  const inbound = { ...own, id: 'inbound-edge', [ownKey]: 'peer', [peerKey]: ANCHOR.registration };
  const { db } = dbFor({ [delegate]: [own, inbound] });
  expect((await harvestSubjectCoverage(db, CTX)).idsByDelegate[delegate]).toEqual(['own-edge']);
  const spec = COVERAGE_MODELS.find((item) => item.model === model)!;
  expect(PII_EXEMPTIONS[model]).toContain('linked/multi-person');
  expect(spec.exportFields).toEqual(fields);
  expect(spec.redact).toEqual({});
  expect(spec.exportFields).not.toContain(peerKey);
});

it('rejects invalid phones even when the caller constructs CoverageContext directly', async () => {
  await expect(harvestSubjectCoverage({}, { ...CTX, phones: ['123456'] }, { models: [] })).rejects.toThrow(/phone.*seven digits/i);
});
it('stores one canonical phone per subject across equivalent input forms', async () => {
  const ctx = subjectCoverageContext({ subjectEmail: ADA, phones: ['+44 20 7946 0958', '0044 20 7946 0958'] });
  expect(ctx.phones).toEqual(['442079460958']);
  expect((await harvestSubjectCoverage({}, ctx, { models: [] })).phones).toEqual(['442079460958']);
});
it('uses the exact original digits index expression for all phone lookups', async () => {
  const root = resolve('prisma/migrations');
  const sql = readdirSync(root).filter((name) => /^\d/.test(name)).map((name) => readFileSync(resolve(root, name, 'migration.sql'), 'utf8')).join('\n');
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) {
    await findIdsByPhone({ $queryRaw: async (query: { sql: string }) => {
      const expression = query.sql.split(' WHERE ')[1]!.split(' = ANY')[0]!;
      expect(sql).toContain(`"${table}_${columns[0]}_digits_idx" ON "${table}" (${expression});`);
      return [];
    } }, table as keyof typeof PHONE_COLUMNS, columns[0], ['+442079460958']);
  }
});

it('filters legacy and foreign-suffix prefix candidates without aborting the harvest', async () => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === 'volunteerSignup')!;
  const { db } = dbFor({ volunteerSignup: [
    { id: 'own', email: volunteerErasedAlias(ADA, 'own') },
    { id: 'legacy', email: legacyAnonymizeEmail(ADA).replace('@', '.suffix@') },
    { id: 'foreign-suffix', email: volunteerErasedAlias(ADA, 'different-row') },
  ] });
  expect((await harvestSubjectCoverage(db, CTX, { models: [spec] })).idsByDelegate.volunteerSignup).toEqual(['own']);
});
it('keeps record ownership independent of justification wording', async () => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === 'directoryProfile')!;
  const { db } = dbFor({ directoryProfile: [{ id: 'own', registrationId: ANCHOR.registration }] });
  const models = [{ ...spec, ownershipJustification: "The subject's own Registration owns this directory profile." }];
  expect((await harvestSubjectCoverage(db, CTX, { models })).idsByDelegate.directoryProfile).toEqual(['own']);
});
it('rejects an undeclared record ownership selector before querying', async () => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === 'directoryProfile')!;
  const { db } = dbFor({});
  await expect(harvestSubjectCoverage(db, CTX, { models: [{ ...spec, ownedVia: [] } as CoverageModel] })).rejects.toThrow(/ownedVia/);
});
it('starts independent model reads concurrently after contact seeding', async () => {
  const models = COVERAGE_MODELS.filter((spec) => ['newsletterSubscriber', 'supportChat'].includes(spec.delegate));
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const db = Object.fromEntries(models.map((spec) => [spec.delegate, { findMany: async () => {
    started.push(spec.delegate);
    await gate;
    return [];
  } }]));
  const harvest = harvestSubjectCoverage(db, CTX, { models, concurrency: 2 });
  await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 100 }).finally(release);
  await harvest;
});
it('completes discovery with a one-connection pool, including nested lookups', async () => {
  const models = COVERAGE_MODELS.filter((spec) => ['crmContact', 'volunteerSignup', 'auditLog', 'domainEvent'].includes(spec.delegate));
  let busy = false;
  let completed = 0;
  // Scale a 5-second acquire timeout / 10-second query to milliseconds.
  const query = async () => {
    if (busy) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (busy) throw new Error('pool acquisition timed out');
    }
    busy = true;
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      completed += 1;
      return [];
    } finally { busy = false; }
  };
  const db = { ...Object.fromEntries(models.map((spec) => [spec.delegate, { findMany: query }])), $queryRaw: query };
  const harvest = await harvestSubjectCoverage(db, CTX, { models });
  expect(harvest.idsByDelegate).toEqual({ crmContact: [], volunteerSignup: [], auditLog: [], domainEvent: [] });
  expect(completed).toBeGreaterThanOrEqual(10);
});
it('limits configured discovery concurrency across models', async () => {
  const models = COVERAGE_MODELS.filter((spec) => spec.ownership !== 'config' && (spec.email?.length ?? 0) > 0 && spec.delegate !== 'crmContact' && !spec.phone?.length).slice(0, 8);
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const db = Object.fromEntries(models.map((spec) => [spec.delegate, { findMany: async () => {
    started.push(spec.delegate);
    await gate;
    return [];
  } }]));
  const harvest = harvestSubjectCoverage(db, CTX, { models, concurrency: 4 });
  await vi.waitFor(() => expect(started).toHaveLength(4), { timeout: 100 }).finally(release);
  expect(Object.keys((await harvest).idsByDelegate)).toHaveLength(8);
});
it.each([0, -1, 1.5, 5, NaN, Infinity])('rejects invalid discovery concurrency %s', async (concurrency) => {
  await expect(harvestSubjectCoverage({}, CTX, { models: [], concurrency })).rejects.toThrow(/concurrency/);
});
it('checks a retained receipt once and never loads unrelated receipts', async () => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === 'auditLog')!;
  let reads = 0;
  const receipt = { id: 'own', actorId: 'staff', action: 'data_subject.export', get diff() { reads += 1; return { email: ADA }; } };
  const queries: unknown[] = [];
  const db = {
    $queryRaw: async (query: { sql: string; values: unknown[] }) => {
      expect(query.sql).toContain(' @> ');
      expect(query.values).toContain('ada@example.com');
      return [{ id: 'own' }];
    },
    auditLog: { findMany: async (args: { where: unknown }) => {
      queries.push(args.where);
      expect(whereMatches({ id: 'neighbor', actorId: 'staff', action: 'data_subject.export' }, args.where)).toBe(false);
      return [receipt];
    } },
  };
  expect((await harvestSubjectCoverage(db, CTX, { models: [spec] })).idsByDelegate.auditLog).toEqual(['own']);
  expect(queries).toHaveLength(1);
  expect(reads).toBe(1);
});
it('requires an erasure key even when the requested email is already an alias', async () => {
  const email = anonymizeEmail(ADA);
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  try { await expect(harvestSubjectCoverage({}, { ...CTX, subjectEmail: email }, { models: [] })).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/); }
  finally { vi.unstubAllEnvs(); }
});

it('evaluates each process receipt only once', async () => {
  const spec = COVERAGE_MODELS.find((item) => item.delegate === 'auditLog')!;
  let reads = 0;
  const row = { id: 'own', actorId: 'staff', action: 'data_subject.export', get diff() { reads += 1; return { email: ADA }; } };
  const db = { $queryRaw: async () => [{ id: 'own' }], auditLog: { findMany: async () => [row] } };
  expect((await harvestSubjectCoverage(db, CTX, { models: [spec] })).idsByDelegate.auditLog).toEqual(['own']);
  expect(reads).toBe(1);
});
it.each(['AuditLog', 'DomainEvent'] as const)('uses a matching GIN expression to bound %s receipt candidates', async (table) => {
  const { findReceiptIds } = await import('../../src/lib/data-subject-rights/email-lookup');
  const root = resolve('prisma/migrations');
  const sql = readdirSync(root).filter((name) => name.includes('_dsar_receipt_tokens_')).map((name) => readFileSync(resolve(root, name, 'migration.sql'), 'utf8')).join('\n');
  const rows = await findReceiptIds({ $queryRaw: async (query: { sql: string; values: unknown[] }) => {
    const expression = query.sql.split('AND ')[1]!.split(' @> ')[0]!;
    const predicate = query.sql.split('WHERE ')[1]!.split(/\n\s*AND /)[0]!;
    const action = table === 'AuditLog' ? 'action' : 'name';
    expect(predicate).toBe(`"${action}" IN ('data_subject.erasure', 'data_subject.export', 'data_subject.watchdog_failed', 'data_subject.erasure_verified')`);
    expect(sql).toContain(`ON "${table}" USING GIN (${expression}) WHERE ${predicate};`);
    const fields = table === 'AuditLog'
      ? `coalesce("diff"::text, '') || ' ' || "entityId" || ' ' || "entityType" || ' ' || coalesce("ip", '')`
      : `"payload"::text || ' ' || coalesce("eventId", '')`;
    const literal = `regexp_split_to_array(regexp_replace(lower((${fields}) COLLATE "C"), '[a-z0-9]{255,}', ' ', 'g'), '[^a-z0-9]+')`;
    const separated = String.raw`regexp_split_to_array(regexp_replace(regexp_replace(lower((${fields}) COLLATE "C"), '\\(?:[bfnrt]|u00[01][0-9a-f])', ' ', 'g'), '[a-z0-9]{255,}', ' ', 'g'), '[^a-z0-9]+')`;
    expect(expression).toBe(`(${literal} || ${separated})`);
    expect(query.sql).toContain(`lower(?::text COLLATE "C")`);
    expect(query.values[0]).toBe('ada@example.com');
    expect(query.values[1]).toEqual(expect.arrayContaining(['', 'n', 't', 'u0001']));
    return [{ id: 'candidate' }];
  } }, table, ADA);
  expect(rows).toEqual(['candidate']);
});

it('does not derive another alias merely to validate the erasure key', async () => {
  const email = anonymizeEmail(ADA);
  const derive = vi.spyOn(aliasHelpers, 'anonymizeEmail');
  try {
    const harvest = await harvestSubjectCoverage({}, { ...CTX, subjectEmail: email }, { models: [] });
    expect(harvest.emails).toEqual([email]);
    expect(derive).not.toHaveBeenCalled();
  } finally { derive.mockRestore(); }
});

it('fails closed when phone discovery cannot compare formatted stored values', async () => {
  const spec = COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!;
  const findMany = vi.fn(async () => []);
  await expect(harvestSubjectCoverage({ broadcastRecipient: { findMany } }, CTX, { models: [spec] }))
    .rejects.toThrow(/phone discovery requires indexed SQL/i);
  expect(findMany).not.toHaveBeenCalled();
});
it('stops workers pulling more models after a discovery failure and drains active work', async () => {
  const models = COVERAGE_MODELS.filter(s => ['Invitee', 'EventMember', 'Lead'].includes(s.model));
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started: string[] = [];
  const failure = new Error('first failure');
  const db = Object.fromEntries(models.map((s, index) => [s.delegate, { findMany: async () => {
    started.push(s.model);
    if (index === 0) throw failure;
    await blocked;
    return [];
  } }]));
  let finished = false;
  const result = harvestSubjectCoverage(db, CTX, { models, concurrency: 2 }).catch(e => { finished = true; return e; });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(finished).toBe(false);
  release();
  expect(await result).toBe(failure);
  expect(started).toEqual(models.slice(0, 2).map(s => s.model));
});
it('rejects incomplete kind-qualified selectors before discovery', async () => {
  const original = COVERAGE_MODELS.find(s => s.model === 'EventMember')!;
  for (const tuple of [['id', 'clerk', 'kind'], ['id', 'clerk', undefined, 'PERSON'], ['id', 'clerk', 'kind', '']] as const) {
    await expect(harvestSubjectCoverage({ eventMember: { findMany: async () => [] } }, CTX,
      { models: [{ ...original, id: [tuple] }] })).rejects.toThrow(/kind.*value/i);
  }
});
it('keeps multi-prefix lookup within one connection and deduplicates results', async () => {
  const { findIdsByLowerPrefix } = await import('../../src/lib/data-subject-rights/email-lookup');
  let active = 0;
  const seen: unknown[] = [];
  const ids = await findIdsByLowerPrefix({ $queryRaw: async (query: { values: unknown[] }) => {
    expect(++active).toBe(1);
    seen.push(query.values[0]);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return [{ id: 'shared' }, { id: String(query.values[0]) }];
  } }, 'VolunteerProfile', 'email', ['ERASED+FIRST.', '', 'ERASED+SECOND.']);
  expect(seen).toEqual(['erased+first.', 'erased+second.']);
  expect(ids).toEqual(['shared', 'erased+first.', 'erased+second.']);
});

it('keeps both receipt migration action lists equal to the runtime action catalog', async () => {
  const { DATA_SUBJECT_PROCESS_ACTIONS } = await import('../../src/lib/data-subject-rights/email-lookup');
  const root = resolve('prisma/migrations');
  const names = readdirSync(root).filter(name => name.includes('_dsar_receipt_tokens_'));
  expect(names).toHaveLength(2);
  for (const name of names) {
    const sql = readFileSync(resolve(root, name, 'migration.sql'), 'utf8');
    const predicate = /WHERE "(?:action|name)" IN \(([^)]+)\)/.exec(sql)![1]!;
    expect([...predicate.matchAll(/'([^']+)'/g)].map(match => match[1])).toEqual([...DATA_SUBJECT_PROCESS_ACTIONS]);
  }
});
it('accepts the canonical context produced from repeated international prefixes', async () => {
  const ctx = subjectCoverageContext({ subjectEmail: ADA, phones: ['0000 1234 5678', '+12345678'] });
  expect(ctx.phones).toEqual(['12345678']);
  expect((await harvestSubjectCoverage({}, ctx, { models: [] })).phones).toEqual(['12345678']);
});

it.each(['AuditLog', 'DomainEvent'])('chunks Unicode-only receipt ids without losing owned rows: %s', async (model) => {
  const spec = COVERAGE_MODELS.find(s => s.model === model)!;
  const email = '值@例.中国';
  const rows = Array.from({ length: 2505 }, (_, index) => ({
    id: `receipt-${String(index).padStart(4, '0')}`, actorId: index === 0 ? email : 'staff',
    ...(model === 'AuditLog'
      ? { action: 'data_subject.export', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { email: index % 2 ? GRACE : email } }
      : { name: 'data_subject.export', payload: { email: index % 2 ? GRACE : email } }),
  }));
  const batches = new Map<number, string[]>();
  const db = {
    $queryRaw: async () => rows.map(({ id }) => ({ id })),
    [spec.delegate]: { findMany: async (args: { where: { OR?: Array<{ id?: { in: string[] } }>; id?: { in: string[] } }; take: number; cursor?: { id: string }; skip?: number }) => {
      const ids = args.where.id?.in ?? args.where.OR?.find(clause => clause.id)?.id?.in ?? [];
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.length).toBeLessThanOrEqual(1000);
      if (!args.cursor) batches.set(batches.size, ids);
      return page(rows, args);
    } },
  };
  const result = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email }), { models: [spec] });
  expect([...batches.values()].map(ids => ids.length)).toEqual([1000, 1000, 505]);
  expect([...batches.values()].flat()).toEqual(rows.map(row => row.id));
  expect(result.idsByDelegate[spec.delegate]).toEqual(rows.filter((_, index) => index % 2 === 0).map(row => row.id));
});

it.each(['5551234567', '+15551234567', '%2B15551234567'])(
  'expands both NANP digit forms for every indexed phone selector: %s', async phone => {
    for (const [table, columns] of Object.entries(PHONE_COLUMNS)) {
      await findIdsByPhone({ $queryRaw: async (query: { sql: string; values: unknown[] }) => {
        expect(query.sql).toContain(`regexp_replace("${columns[0]}", '[^0-9]', '', 'g') = ANY`);
        expect(query.values[0]).toEqual(expect.arrayContaining(['5551234567', '15551234567', '005551234567', '0015551234567']));
        expect(query.values[1]).toEqual(expect.arrayContaining(['5551234567', '15551234567']));
        return [];
      } }, table as keyof typeof PHONE_COLUMNS, columns[0], [phone]);
    }
  },
);

it.each([
  ['13812345678', ['13812345678']],
  ['+15551234567', ['15551234567', '5551234567']],
  ['%2B15551234567', ['15551234567', '5551234567']],
  ['15551234567', ['15551234567']],
])('retains subject phone intent through coverage and SQL: %s', async (phone, expected) => {
  const ctx = subjectCoverageContext({ subjectEmail: ADA, phones: [phone] });
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) {
    await findIdsByPhone({ $queryRaw: async (query: { values: unknown[] }) => {
      expect(query.values[1]).toEqual(expected);
      return [];
    } }, table as keyof typeof PHONE_COLUMNS, columns[0], ctx.phones);
  }
  expect(phoneValueMatches('555-123-4567', new Set(ctx.phones))).toBe(expected.includes('5551234567'));
});
