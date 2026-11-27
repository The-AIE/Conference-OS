/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  anonymizeEmail,
  claimSubjectLedger,
  isAnonymizedEmail,
  legacyAnonymizeEmail,
  normalizeSubjectEmail, volunteerErasedAlias,
  subjectLedgerKey,
} from '../../src/lib/data-subject-rights/alias';
import { EMAIL_COLUMNS, lowerEmailIdsSql, lowerEmailPrefixIdsSql } from '../../src/lib/data-subject-rights/email-lookup';
import {
  eraseSubjectCoverage,
  harvestSubjectCoverage,
  exportSubjectCoverage,
  type CoverageContext,
} from '../../src/lib/data-subject-rights/coverage';
import {
  COVERAGE_MODELS,
  REMOVED_LINKED_MODELS,
  type CoverageModel,
} from '../../src/lib/data-subject-rights/coverage-models';
import { ERASE_MODELS, PII_EXEMPTIONS } from '../../src/lib/data-subject-rights/inventory';
import { redactString, rewriteReceiptEmails, valueMentionsSubject, OTHER_PERSON } from '../../src/lib/data-subject-rights/redact';
import { phoneValueMatches, subjectPhoneDigits } from '../../src/lib/data-subject-rights/phone-lookup';
import { REDACTED_NAME } from '../../src/lib/data-subject-rights/subject';

const ADA = 'ada@example.com';
const GRACE = 'grace@example.com';

const ANCHOR: Record<string, string> = {
  registration: 'anchor_registration', clerk: 'anchor_clerk', contact: 'anchor_contact', cfp: 'anchor_cfp', volunteer: 'anchor_volunteer', chat: 'anchor_chat', case: 'anchor_case',
  subject: 'anchor_contact',
};

const CTX: CoverageContext = {
  subjectEmail: ADA, registrationIds: [ANCHOR.registration!], clerkIds: [ANCHOR.clerk!], cfpIds: [ANCHOR.cfp!], volunteerIds: [ANCHOR.volunteer!], phones: ['+15551212'],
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
    matched = matched.slice(index + 1);
  }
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
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Row }) => {
        const ids = new Set(where.id.in);
        let count = 0;
        for (let index = 0; index < rows.length; index += 1) {
          if (ids.has(rows[index]!.id)) {
            rows[index] = { ...rows[index]!, ...data };
            count += 1;
          }
        }
        return { count };
      },
    };
  }
  return { db, tables, calls };
}

/** Wire a linked table the catalog no longer walks. Re-adding the model makes erasure call this delegate. */
function attachLinked(
  db: Record<string, unknown>, tables: Map<string, Row[]>, name: string, rows: Row[],
) {
  if (tables.has(name)) return;
  const stored = rows.map((row) => ({ ...row }));
  tables.set(name, stored);
  db[name] = {
    findMany: async (args: { where?: unknown; take?: number; cursor?: { id?: string } }) => page(stored, args),
    updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Row }) => {
      const ids = new Set(where.id.in);
      let count = 0;
      for (let index = 0; index < stored.length; index += 1) {
        if (ids.has(stored[index]!.id)) {
          stored[index] = { ...stored[index]!, ...data };
          count += 1;
        }
      }
      return { count };
    },
  };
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

function changed(spec: CoverageModel, before: Row, after: Row): boolean {
  const alias = anonymizeEmail(ADA);
  for (const [key, op] of Object.entries(spec.redact)) {
    const value = after[key];
    if (op === 'alias' || op === 'aliasAny' || op === 'aliasRow') {
      const original = before[key];
      if (typeof original === 'string' && original.length > 0) {
        if (isAnonymizedEmail(original)) {
          if (value !== normalizeSubjectEmail(original)) return false;
        } else if (op === 'aliasRow') {
          if (value !== volunteerErasedAlias(ADA, before.id)) return false;
        } else if (op === 'aliasAny' || original.toLowerCase() === ADA) {
          if (value !== alias) return false;
        }
      }
    } else if (op === 'name' && typeof before[key] === 'string' && before[key] !== '') {
      if (value !== REDACTED_NAME) return false;
    } else if (op === 'text' && typeof before[key] === 'string' && before[key] !== '') {
      if (value !== '[redacted]') return false;
    } else if (op === 'null' && before[key] != null && value !== null) return false;
    else if (op === 'empty' && JSON.stringify(value) !== '[]') return false;
    else if (op === 'token') {
      if (typeof value !== 'string' || !/^erased\.[0-9a-f]{64}$/.test(value)) return false;
      if (value === before[key]) return false;
    }
    else if (op === 'off' && value !== false) return false;
    else if (op === 'json') {
      const blob = JSON.stringify(value);
      if (blob.includes(ADA)) return false;
    } else if (op === 'emails') {
      const blob = JSON.stringify(value);
      if (blob.includes(ADA)) return false;
      if (typeof before[key] !== 'string' && !blob.includes('other@example.com')) return false;
    }
  }
  return Object.keys(spec.redact).length > 0;
}

describe('subject coverage engine', () => {
  it('redacts each inventoried model, leaves the neighbor, and is idempotent', async () => {
    expect(COVERAGE_MODELS.length).toBeGreaterThan(10);
    const owned = COVERAGE_MODELS.filter((spec) => spec.ownership === 'owned');
    expect(owned.length).toBeGreaterThan(10);
    const supplied = new Set(['registration', 'clerk', 'cfp', 'volunteer', 'contact']);
    const reachable = (spec: CoverageModel) =>
      (spec.email ?? []).length > 0 ||
      (spec.emailList ?? []).length > 0 ||
      spec.actor === true ||
      (spec.id ?? []).some(([, anchor]) => supplied.has(anchor));
    for (const spec of owned) {
      if (!reachable(spec)) {
        const subject = fill(spec, 'ada');
        const { db, tables } = dbFor({ ...parents(spec), [spec.delegate]: [subject] });
        const before = JSON.stringify(tables.get(spec.delegate));
        const exported = await exportSubjectCoverage(db, CTX);
        expect(exported[spec.model], spec.model).toBeUndefined();
        await eraseSubjectCoverage(db, CTX);
        expect(JSON.stringify(tables.get(spec.delegate)), spec.model).toBe(before);
        continue;
      }
      const subject = fill(spec, 'ada');
      const other = fill(spec, 'grace');
      const seed = { ...parents(spec), [spec.delegate]: [subject, other] };
      const { db, tables } = dbFor(seed);
      const beforeOther = JSON.stringify(other);
      const exported = await exportSubjectCoverage(db, CTX);
      const exportedIds = (exported[spec.model] ?? []).map((row) => row.id);
      expect(exportedIds, spec.model).toContain(subject.id);
      expect(exportedIds, spec.model).not.toContain(other.id);
      const updated = await eraseSubjectCoverage(db, CTX);
      const rows = tables.get(spec.delegate) ?? [];
      const ada = rows.find((row) => row.id === subject.id)!;
      const grace = rows.find((row) => row.id === other.id)!;
      expect(JSON.stringify(grace), spec.model).toBe(beforeOther);
      if (Object.keys(spec.redact).length === 0) {
        expect(JSON.stringify(ada), spec.model).toBe(JSON.stringify(subject));
        expect(updated, spec.model).toBeGreaterThanOrEqual(0);
      } else {
        expect(changed(spec, subject, ada), spec.model).toBe(true);
        expect(updated, spec.model).toBeGreaterThan(0);
      }
      expect(await eraseSubjectCoverage(db, CTX), spec.model).toBe(0);
      expect(JSON.stringify(rows.find((row) => row.id === subject.id)), spec.model).toBe(
        JSON.stringify(ada),
      );
    }
  });

  it('keeps an unsalted alias in place and still finds it', async () => {
    const legacy = legacyAnonymizeEmail(ADA);
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: 'crm_legacy', email: legacy, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.CrmContact?.map((row) => row.id)).toEqual(['crm_legacy']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('crmContact')?.[0]?.email).toBe(legacy);
    expect(tables.get('crmContact')?.[0]?.firstName).toBe(REDACTED_NAME);
    expect(await eraseSubjectCoverage(db, CTX)).toBe(0);
    expect(tables.get('crmContact')?.[0]?.email).toBe(legacy);
  });

  it('throws when the key is missing before it reads a table', async () => {
    const previous = process.env.DATA_SUBJECT_ERASURE_KEY;
    delete process.env.DATA_SUBJECT_ERASURE_KEY;
    try {
      const { db, tables, calls } = dbFor({
        crmContact: [
          {
            id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
          },
        ],
      });
      await expect(eraseSubjectCoverage(db, CTX)).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
      expect(calls.get('crmContact') ?? 0).toBe(0);
      expect(tables.get('crmContact')?.[0]?.email).toBe(ADA);
    } finally {
      if (previous === undefined) delete process.env.DATA_SUBJECT_ERASURE_KEY;
      else process.env.DATA_SUBJECT_ERASURE_KEY = previous;
    }
  });

  it('throws when a delegate, a page, or a write count cannot be evaluated', async () => {
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
        },
      ],
    });
    const broken = { ...db, crmContact: { findMany: async () => [{ id: 'crm_ada', email: ADA }] } };
    await expect(eraseSubjectCoverage(broken, CTX)).rejects.toThrow(/cannot write crmContact/);
    expect(tables.get('crmContact')?.[0]?.email).toBe(ADA);

    const lying = {
      ...db,
      crmContact: {
        findMany: async () => ({ not: 'a list' }), updateMany: async () => ({ count: 1 }),
      },
    };
    await expect(eraseSubjectCoverage(lying, CTX)).rejects.toThrow(/did not return a list/);

    const repeated = {
      ...db,
      crmContact: {
        findMany: async () => [
          { id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [] },
          { id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [] },
        ],
        updateMany: async () => ({ count: 1 }),
      },
    };
    await expect(eraseSubjectCoverage(repeated, CTX)).rejects.toThrow(/repeated id/);

    const short = {
      ...db,
      crmContact: {
        findMany: dbFor({}).db.crmContact
          ? (db as { crmContact: { findMany: (args: unknown) => Promise<unknown> } }).crmContact.findMany
          : async () => [],
        updateMany: async () => ({ count: 0 }),
      },
    };
    // Use the real finder so the row is selected, then lie about the count.
    const real = dbFor({
      crmContact: [
        {
          id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
        },
      ],
    });
    (real.db.crmContact as { updateMany: () => Promise<{ count: number }> }).updateMany =
      async () => ({ count: 0 });
    await expect(eraseSubjectCoverage(real.db, CTX)).rejects.toThrow(/wrote 0 of/);
    expect(short).toBeTruthy();
  });

  it('throws when an export query returns a stranger', async () => {
    const { db } = dbFor({});
    (db.crmContact as { findMany: () => Promise<Row[]> }).findMany = async () => [
      {
        id: 'crm_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
      },
      {
        id: 'crm_stranger', email: 'stranger@example.com', firstName: 'Stranger', lastName: 'Danger', phone: null, tags: [], roleHints: [],
      },
    ];
    await expect(exportSubjectCoverage(db, CTX)).rejects.toThrow(/not this subject/);
  });

  it('refuses to treat a broken ledger read as an empty history', async () => {
    await expect(
      claimSubjectLedger(
        { dataSubjectRequest: { findMany: async () => ({}) as never } },
        ADA,
      ),
    ).rejects.toThrow(/did not return a list/);
    await expect(
      claimSubjectLedger(
        {
          dataSubjectRequest: {
            findMany: async () => [{ subjectEmail: ADA }] as never,
          },
        },
        ADA,
      ),
    ).rejects.toThrow(/no id/);
    await expect(
      claimSubjectLedger(
        {
          dataSubjectRequest: {
            findMany: async () => [
              { id: 'old', subjectEmail: ADA, status: 'COMPLETED', type: 'ERASURE' },
            ],
          },
        },
        ADA,
      ),
    ).rejects.toThrow(/cannot rewrite/);
    const rows = await claimSubjectLedger(
      { dataSubjectRequest: { findMany: async () => [] } },
      ADA,
    );
    expect(rows).toEqual([]);
  });

  it('matches a stored email with lower() equality and does not treat actorId as an email', () => {
    const query = lowerEmailIdsSql('Registration', 'email', ['Ada@Example.com']);
    expect(query.sql).toContain('lower(');
    expect(query.sql).toContain('"email"');
    expect(query.sql).toContain('= ANY');
    expect(query.sql.toLowerCase()).not.toContain('ilike');
    expect(() => lowerEmailIdsSql('AuditLog' as never, 'actorId', ['ada@example.com'])).toThrow(/unsupported/);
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

  it('rewrites a mixed-case plaintext ledger row when the request is lowercase', async () => {
    const stored = 'ADA@example.com';
    const requested = 'ada@example.com';
    const key = subjectLedgerKey(requested);
    const row = {
      id: 'old_case', subjectEmail: stored, status: 'COMPLETED', type: 'EXPORT',
    };
    const rewritten: string[] = [];
    const rows = await claimSubjectLedger(
      {
        dataSubjectRequest: {
          findMany: async ({ where }) => {
            if ('id' in where && Array.isArray(where.id.in)) {
              return where.id.in.includes(row.id) ? [row] : [];
            }
            if (!('OR' in where)) return [];
            const hit = where.OR.some((clause) => {
              const spec = clause.subjectEmail;
              if (typeof spec === 'string') return spec === stored || spec === key;
              return (
                spec.mode === 'insensitive' &&
                stored.trim().toLowerCase() === spec.equals.trim().toLowerCase()
              );
            });
            return hit ? [row] : [];
          },
          update: async ({ data }) => {
            rewritten.push(data.subjectEmail);
            row.subjectEmail = data.subjectEmail;
          },
        },
      },
      requested,
    );
    expect(rewritten).toEqual([key]);
    expect(rows[0]?.subjectEmail).toBe(key);
    expect(row.subjectEmail).not.toBe(stored);
  });

  it('does not export or erase a row that mentions only Ada by name', async () => {
    const { db, tables } = dbFor({
      domainEvent: [
        {
          id: 'evt_ada_name', payload: { note: 'Ada' }, actorId: null,
        },
      ],
      auditLog: [
        {
          id: 'audit_ada_name', diff: { note: 'Ada' }, actorId: null,
        },
      ],
      supportCaseParticipant: [
        {
          id: 'part_name_only', email: 'citation@example.com', name: 'Ada', caseId: 'case_unrelated',
        },
      ],
    });
    const before = JSON.stringify({
      domainEvent: tables.get('domainEvent'), auditLog: tables.get('auditLog'), supportCaseParticipant: tables.get('supportCaseParticipant'),
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.DomainEvent ?? []).toEqual([]);
    expect(exported.AuditLog ?? []).toEqual([]);
    expect(exported.SupportCaseParticipant ?? []).toEqual([]);
    expect(JSON.stringify(exported)).not.toContain('Ada');
    await eraseSubjectCoverage(db, CTX);
    expect(
      JSON.stringify({
        domainEvent: tables.get('domainEvent'), auditLog: tables.get('auditLog'), supportCaseParticipant: tables.get('supportCaseParticipant'),
      }),
    ).toBe(before);
  });

  it('leaves a name inside a matched payload and still replaces the subject email', async () => {
    const { db, tables } = dbFor({
      domainEvent: [
        {
          id: 'evt_ada', actorId: ANCHOR.clerk,
          payload: {
            email: ADA, firstName: 'Ada', lastName: 'Lovelace', file: 'Ada-Lovelace-CV.pdf', note: 'Ada',
          },
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const payload = tables.get('domainEvent')?.[0]?.payload as {
      email: string;
      firstName: string;
      lastName: string;
      file: string;
      note: string;
    };
    expect(payload.email).toBe(anonymizeEmail(ADA));
    expect(payload.firstName).toBe('Ada');
    expect(payload.lastName).toBe('Lovelace');
    expect(payload.file).toBe('Ada-Lovelace-CV.pdf');
    expect(payload.note).toBe('Ada');
  });

  it('exports and erases only the shared-case rows tied to Ada by an exact identifier', async () => {
    const { db, tables } = dbFor({
      supportCase: [
        {
          id: ANCHOR.case!, fromEmail: ADA, fromName: 'Ada Lovelace', subject: 'shared case', csatComment: null,
        },
      ],
      supportCaseParticipant: [
        {
          id: 'part_ada', caseId: ANCHOR.case!, email: ADA, name: 'Ada Lovelace',
        },
        {
          id: 'part_grace', caseId: ANCHOR.case!, email: GRACE, name: 'Grace Hopper',
        },
      ],
    });
    const graceBefore = JSON.stringify(
      tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_grace'),
    );
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.SupportCaseParticipant ?? []).map((row) => row.id)).toEqual(['part_ada']);
    expect((exported.SupportCase ?? []).map((row) => row.id)).toEqual([ANCHOR.case]);
    const exportBlob = JSON.stringify(exported);
    expect(exportBlob).not.toContain(GRACE);
    expect(exportBlob).not.toContain('Grace Hopper');
    expect(exportBlob).toContain('Ada Lovelace');
    await eraseSubjectCoverage(db, CTX);
    expect(
      JSON.stringify(tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_grace')),
    ).toBe(graceBefore);
    expect(tables.get('supportCaseParticipant')?.find((row) => row.id === 'part_ada')).toMatchObject({
      email: anonymizeEmail(ADA), name: REDACTED_NAME,
    });
    expect(tables.get('supportCase')?.find((row) => row.id === ANCHOR.case)).toMatchObject({
      fromEmail: anonymizeEmail(ADA), fromName: REDACTED_NAME,
    });
  });

  it('does not export or erase a message or note on Ada\'s case', async () => {
    const graceMessage = {
      id: 'msg_grace', caseId: ANCHOR.case!, fromEmail: GRACE, toEmails: [ADA], subject: 'Grace wrote this', bodyText: 'Grace message body', bodyHtmlSanitized: '<p>Grace message body</p>',
      attachmentsJson: { filename: 'grace-only.txt' },
    };
    const graceNote = {
      id: 'note_grace', caseId: ANCHOR.case!, authorClerkId: 'clerk_grace', bodyMarkdown: 'Grace note body', mentionedClerkIds: [ANCHOR.clerk!],
    };
    const adaMessage = {
      id: 'msg_ada', caseId: ANCHOR.case!, fromEmail: ADA, toEmails: [GRACE], subject: 'Ada wrote this', bodyText: 'Ada message body', bodyHtmlSanitized: '<p>Ada message body</p>',
      attachmentsJson: null,
    };
    const adaNote = {
      id: 'note_ada', caseId: ANCHOR.case!, authorClerkId: ANCHOR.clerk!, bodyMarkdown: 'Ada note body', mentionedClerkIds: [],
    };
    const seed = {
      supportCase: [
        {
          id: ANCHOR.case!, fromEmail: ADA, fromName: 'Ada Lovelace', subject: 'shared case', csatComment: null,
        },
      ],
      supportCaseMessage: [adaMessage, graceMessage], supportCaseNote: [adaNote, graceNote],
    };
    const { db, tables } = dbFor(seed);
    attachLinked(db, tables, 'supportCaseMessage', seed.supportCaseMessage);
    attachLinked(db, tables, 'supportCaseNote', seed.supportCaseNote);
    const before = JSON.stringify({
      messages: tables.get('supportCaseMessage'), notes: tables.get('supportCaseNote'),
    });

    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.SupportCaseMessage).toBeUndefined();
    expect(exported.SupportCaseNote).toBeUndefined();
    const exportBlob = JSON.stringify(exported);
    expect(exportBlob).not.toContain('Grace message body');
    expect(exportBlob).not.toContain('Ada message body');
    expect(exportBlob).not.toContain('Grace note body');
    expect(exportBlob).not.toContain('grace-only.txt');
    expect(exportBlob).not.toContain(GRACE);

    await eraseSubjectCoverage(db, CTX);
    expect(
      JSON.stringify({
        messages: tables.get('supportCaseMessage'), notes: tables.get('supportCaseNote'),
      }),
    ).toBe(before);
    expect(tables.get('supportCase')?.find((row) => row.id === ANCHOR.case)).toMatchObject({
      fromEmail: anonymizeEmail(ADA), fromName: REDACTED_NAME,
    });
  });

  it('leaves both sides of a two-person AttendeeMessage unchanged', async () => {
    const sentAt = '2026-03-01T00:00:00.000Z';
    const receivedAt = '2026-03-02T00:00:00.000Z';
    const graceMessage = {
      id: 'am_grace', fromRegistrationId: 'reg_grace', toRegistrationId: ANCHOR.registration!, body: 'Grace attendee message', status: 'DELIVERED', createdAt: receivedAt, updatedAt: receivedAt,
      deliveredAt: receivedAt,
    };
    const adaMessage = {
      id: 'am_ada', fromRegistrationId: ANCHOR.registration!, toRegistrationId: 'reg_grace', body: 'Ada attendee message', status: 'DELIVERED', createdAt: sentAt, updatedAt: sentAt,
      deliveredAt: sentAt,
    };
    const rows = [adaMessage, graceMessage];
    const { db, tables } = dbFor({ attendeeMessage: rows });
    attachLinked(db, tables, 'attendeeMessage', rows);
    const before = JSON.stringify(tables.get('attendeeMessage'));
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.AttendeeMessage).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('Grace attendee message');
    expect(JSON.stringify(exported)).not.toContain('Ada attendee message');
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('attendeeMessage'))).toBe(before);
  });

  it('leaves a shared inbound row unchanged when either mailbox is the subject', async () => {
    const row = {
      id: 'inbound_shared', fromEmail: GRACE, toEmail: ADA, subject: 'Grace wrote this subject', rawPayload: { from: GRACE, note: 'Grace Hopper' },
    };
    const { db, tables } = dbFor({ unroutedInboundEmail: [row] });
    attachLinked(db, tables, 'unroutedInboundEmail', [row]);
    const before = JSON.stringify(tables.get('unroutedInboundEmail'));
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.UnroutedInboundEmail).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('Grace wrote this subject');
    expect(JSON.stringify(exported)).not.toContain(GRACE);
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('unroutedInboundEmail'))).toBe(before);
  });

  it('omits unchanged JSON nulls from the erasure write', async () => {
    const writes: Array<Record<string, unknown>> = [];
    const { db, tables } = dbFor({
      bugReport: [
        {
          id: 'bug_ada', reporterEmail: anonymizeEmail(ADA), reporterName: 'Redacted', reporterClerkId: null, description: '[redacted]', title: 'still live', pageUrl: null, screenshotUrl: null,
          pageContext: null,
        },
      ],
    });
    const bugs = db.bugReport as {
      updateMany: (args: { where: { id: { in: string[] } }; data: Record<string, unknown> }) => Promise<{ count: number }>;
    };
    const real = bugs.updateMany.bind(bugs);
    bugs.updateMany = async (args) => {
      writes.push(args.data);
      return real(args);
    };
    await eraseSubjectCoverage(db, CTX);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual({ title: '[redacted]' });
    expect(tables.get('bugReport')?.[0]?.pageContext).toBeNull();
    expect(tables.get('bugReport')?.[0]?.title).toBe('[redacted]');
  });

  it('replaces capability tokens with an unguessable value and keeps it', async () => {
    const { db, tables } = dbFor({
      groupOrder: [
        {
          id: 'go_ada', purchaserEmail: ADA, purchaserFirstName: 'Ada', purchaserLastName: 'Lovelace', accessToken: 'secret-ada',
        },
        {
          id: 'go_ada_2', purchaserEmail: ADA, purchaserFirstName: 'Ada', purchaserLastName: 'Lovelace', accessToken: 'secret-ada-2',
        },
        {
          id: 'go_grace', purchaserEmail: GRACE, purchaserFirstName: 'Grace', purchaserLastName: 'Hopper', accessToken: 'secret-grace',
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const rows = tables.get('groupOrder') ?? [];
    const ada = rows.find((row) => row.id === 'go_ada');
    const ada2 = rows.find((row) => row.id === 'go_ada_2');
    const grace = rows.find((row) => row.id === 'go_grace');
    expect(ada?.accessToken).toMatch(/^erased\.[0-9a-f]{64}$/);
    expect(ada2?.accessToken).toMatch(/^erased\.[0-9a-f]{64}$/);
    expect(ada?.accessToken).not.toBe(ada2?.accessToken);
    expect(String(ada?.accessToken)).not.toContain('go_ada');
    expect(ada?.accessToken).not.toBe('erased:go_ada');
    expect(grace?.accessToken).toBe('secret-grace');
    const kept = ada?.accessToken;
    expect(await eraseSubjectCoverage(db, CTX)).toBe(0);
    expect(tables.get('groupOrder')?.find((row) => row.id === 'go_ada')?.accessToken).toBe(kept);
  });

  it('leaves Event.supportEmail unchanged when that address is the subject', async () => {
    const { db, tables } = dbFor({
      event: [
        {
          id: 'evt_config', name: 'Conference', supportEmail: ADA,
        },
      ],
      organization: [
        {
          id: 'org_config', name: 'Org', contactEmail: ADA,
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.Event).toBeUndefined();
    expect(exported.Organization).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('Conference');
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('event')?.[0]?.supportEmail).toBe(ADA);
    expect(tables.get('organization')?.[0]?.contactEmail).toBe(ADA);
  });

  it('replaces registration id and Clerk id in a selected audit payload', async () => {
    const { db, tables } = dbFor({
      auditLog: [
        {
          id: 'audit_ids', actorType: 'HUMAN', actorId: ANCHOR.clerk, action: 'registration.updated', entityType: 'Registration', entityId: ANCHOR.registration, ip: '9.9.9.9',
          diff: {
            registrationId: ANCHOR.registration, clerkUserId: ANCHOR.clerk, email: ADA, note: 'staff note',
          },
        },
      ],
      domainEvent: [
        {
          id: 'evt_ids', name: 'registration.updated', actorType: 'HUMAN', actorId: ANCHOR.clerk,
          payload: {
            registrationId: ANCHOR.registration, clerkUserId: ANCHOR.clerk, email: ADA,
          },
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const diff = tables.get('auditLog')?.[0]?.diff as Record<string, unknown>;
    const payload = tables.get('domainEvent')?.[0]?.payload as Record<string, unknown>;
    expect(diff.registrationId).toBe('[redacted]');
    expect(diff.clerkUserId).toBe('[redacted]');
    expect(diff.email).toBe(anonymizeEmail(ADA));
    expect(diff.note).toBe('staff note');
    expect(payload.registrationId).toBe('[redacted]');
    expect(payload.clerkUserId).toBe('[redacted]');
    expect(payload.email).toBe(anonymizeEmail(ADA));
    expect(tables.get('auditLog')?.[0]?.actorId).toBe('[redacted]');
    expect(tables.get('auditLog')?.[0]?.ip).toBeNull();
  });

  it('does not export or rewrite an AuditLog whose entityId is the subject and whose actor is staff', async () => {
    const staffDiff = {
      email: ADA, note: 'staff-only-marker', clerkUserId: ANCHOR.clerk,
    };
    const { db, tables } = dbFor({
      auditLog: [
        {
          id: 'audit_entity_only', actorType: 'HUMAN', actorId: 'staff_123', action: 'registration.updated', entityType: 'User', entityId: ANCHOR.clerk, ip: '1.2.3.4',
          createdAt: '2026-02-02T00:00:00.000Z', diff: staffDiff,
        },
        {
          id: 'audit_actor', actorType: 'HUMAN', actorId: ANCHOR.clerk, action: 'profile.updated', entityType: 'User', entityId: ANCHOR.clerk, ip: '9.9.9.9', createdAt: '2026-02-03T00:00:00.000Z',
          diff: { email: ADA, note: 'Ada wrote this' },
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.AuditLog ?? []).map((row) => row.id)).toEqual(['audit_actor']);
    expect(JSON.stringify(exported)).not.toContain('staff-only-marker');
    expect(JSON.stringify(exported)).not.toContain('staff_123');
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('auditLog')?.find((row) => row.id === 'audit_entity_only')).toMatchObject({
      actorId: 'staff_123', entityId: ANCHOR.clerk, ip: '1.2.3.4', diff: staffDiff,
    });
    const actor = tables.get('auditLog')?.find((row) => row.id === 'audit_actor');
    expect(actor?.actorId).toBe('[redacted]');
    expect((actor?.diff as { email?: string }).email).toBe(anonymizeEmail(ADA));
  });

  it('does not select an AuditLog whose actorId is only the subject registration id', async () => {
    const diff = { note: 'registration-actor-marker', registrationId: ANCHOR.registration };
    const { db, tables } = dbFor({
      auditLog: [
        {
          id: 'audit_reg_actor', actorType: 'HUMAN', actorId: ANCHOR.registration, action: 'registration.updated', entityType: 'Registration', entityId: ANCHOR.registration,
          diff,
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.AuditLog).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('registration-actor-marker');
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('auditLog')?.[0]).toMatchObject({
      actorId: ANCHOR.registration, entityId: ANCHOR.registration,
      diff,
    });
  });

  it('clears a directory interest list instead of leaving the array', async () => {
    const { db, tables } = dbFor({
      directoryProfile: [
        {
          id: 'dir_ada', registrationId: ANCHOR.registration!, bio: 'Analyst', interests: ['cryptography', 'Ada Lovelace'], photoUrl: null, xHandle: null, linkedinUrl: null, websiteUrl: null,
          githubUrl: null,
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('directoryProfile')?.[0]?.interests).toEqual([]);
    expect(JSON.stringify(tables.get('directoryProfile')?.[0]?.interests)).not.toContain('Ada');
  });

  it('redacts bug-report title and urls', async () => {
    const { db, tables } = dbFor({
      bugReport: [
        {
          id: 'bug_ada', reporterEmail: ADA, reporterName: 'Ada Lovelace', reporterClerkId: ANCHOR.clerk!, description: 'the form failed', title: 'Ada Lovelace crash',
          pageUrl: `https://example.com/${ADA}/register`, screenshotUrl: `https://cdn.example/${ADA}/shot.png`, pageContext: { email: ADA },
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const bug = tables.get('bugReport')?.[0];
    expect(bug?.title).toBe('[redacted]');
    expect(bug?.pageUrl).toBeNull();
    expect(bug?.screenshotUrl).toBeNull();
    expect(JSON.stringify(bug)).not.toContain(ADA);
  });

  it("masks another person's email inside Ada's bug-report description", async () => {
    const description =
      "Grace's email is grace@example.com. Ada's email is ada@example.com. Call Grace at +1 (555) 999-8888 or Ada at +1 (555) 121-2.";
    const { db } = dbFor({
      bugReport: [
        {
          id: 'bug_ada', reporterEmail: ADA, reporterName: 'Ada Lovelace',
          description,
          title: 'form failed',
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    const text = String(exported.BugReport?.[0]?.description);
    expect(text).toContain("Grace's email is [other-email]");
    expect(text).toContain(ADA);
    expect(text).not.toContain(GRACE);
    expect(text).toContain('[other-phone]');
    expect(text).not.toContain('999-8888');
    expect(text).toContain('+1 (555) 121-2');
  });

  it('leaves CRM notes reached through another record unchanged', async () => {
    const notes = [
      {
        id: 'note_reg', subjectKind: 'REGISTRATION', subjectId: ANCHOR.registration!, body: 'registration secret',
      },
      {
        id: 'note_other_reg', subjectKind: 'REGISTRATION', subjectId: 'other_registration', body: 'someone else',
      },
      {
        id: 'note_confused', subjectKind: 'PARTNER', subjectId: ANCHOR.registration!, body: 'same id, different kind',
      },
      {
        id: 'note_partner', subjectKind: 'PARTNER', subjectId: ANCHOR.contact!, body: 'partner secret',
      },
    ];
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: ANCHOR.contact!, email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
        },
      ],
      crmNote: notes,
    });
    attachLinked(db, tables, 'crmNote', notes);
    const before = JSON.stringify(tables.get('crmNote'));
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.CrmNote).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('registration secret');
    expect(JSON.stringify(exported)).not.toContain('partner secret');
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('crmNote'))).toBe(before);
    expect(tables.get('crmContact')?.[0]?.email).toBe(volunteerErasedAlias(ADA, String(tables.get('crmContact')?.[0]?.id)));
  });

  it('loads consent by Clerk id and aliases the stored address', async () => {
    const { db, tables } = dbFor({
      attendeeConsent: [
        {
          id: 'con_old', attendeeEmail: 'old-ada@example.com', clerkUserId: ANCHOR.clerk!, sourceIp: '9.9.9.9', consentText: 'template stays',
        },
        {
          id: 'con_grace', attendeeEmail: GRACE, clerkUserId: 'other_clerk', sourceIp: '8.8.8.8', consentText: 'template stays',
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.AttendeeConsent ?? []).map((row) => row.id)).toEqual(['con_old']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('attendeeConsent')?.find((row) => row.id === 'con_old')).toMatchObject({
      attendeeEmail: anonymizeEmail(ADA), clerkUserId: null, sourceIp: null, consentText: 'template stays',
    });
    expect(tables.get('attendeeConsent')?.find((row) => row.id === 'con_grace')?.attendeeEmail).toBe(
      GRACE,
    );
  });
});

const LATER_PHONE = '+15557654321';
const PREVIOUS_MAILBOX = 'previous@example.com';
const SUPERSTRING_MAILBOX = 'old-ada@example.com';
const NEIGHBOR_MAILBOX = 'not-ada@example.com';

function laterPhoneSeed(): Record<string, Row[]> {
  return {
    domainEvent: [
      {
        id: 'evt_phone', payload: { note: LATER_PHONE }, actorId: ANCHOR.clerk,
      },
      {
        id: 'evt_other_phone', payload: { note: '+15550000000' }, actorId: 'other_clerk',
      },
    ],
    crmContact: [
      {
        id: 'crm_later_phone', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: LATER_PHONE, tags: [], roleHints: [],
      },
    ],
  };
}

function consentEventSeed(): Record<string, Row[]> {
  return {
    attendeeConsent: [
      {
        id: 'con_previous', attendeeEmail: PREVIOUS_MAILBOX, clerkUserId: ANCHOR.clerk!, sourceIp: '9.9.9.9',
      },
    ],
    domainEvent: [
      {
        id: 'evt_previous', payload: { note: `mailbox ${PREVIOUS_MAILBOX}` }, actorId: ANCHOR.clerk,
      },
      {
        id: 'evt_grace', payload: { note: `mailbox ${GRACE}` }, actorId: 'staff_actor',
      },
    ],
  };
}

function noInitialPhone(): CoverageContext {
  return { ...CTX, phones: [] };
}

function shuffleCatalog(seed: number): CoverageModel[] {
  const order = [...COVERAGE_MODELS];
  let state = seed >>> 0;
  for (let index = order.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const swap = state % (index + 1);
    const current = order[index]!;
    order[index] = order[swap]!;
    order[swap] = current;
  }
  return order;
}

function reversedDependencyOrder(): CoverageModel[] {
  for (let seed = 1; seed < 5000; seed += 1) {
    const order = shuffleCatalog(seed);
    const contact = order.findIndex((spec) => spec.delegate === 'crmContact');
    const event = order.findIndex((spec) => spec.delegate === 'domainEvent');
    const consent = order.findIndex((spec) => spec.delegate === 'attendeeConsent');
    if (event < contact && event < consent) return order;
  }
  throw new Error('no shuffled catalog put the dependent models first');
}

describe('identifier discovery does not grow from data rows', () => {
  it('does not learn a phone from a contact into the subject set', async () => {
    const ctx = noInitialPhone();
    const { db, tables } = dbFor(laterPhoneSeed());
    const exported = await exportSubjectCoverage(db, ctx);
    const ids = (exported.DomainEvent ?? []).map((row) => row.id);
    expect(ids).toContain('evt_phone');
    expect(ids).not.toContain('evt_other_phone');
    await eraseSubjectCoverage(db, ctx);
    const phoneBody = JSON.stringify(
      tables.get('domainEvent')?.find((row) => row.id === 'evt_phone')?.payload,
    );
    expect(phoneBody).toContain(LATER_PHONE);
    expect(phoneBody).not.toContain('[redacted]');
    expect(
      JSON.stringify(tables.get('domainEvent')?.find((row) => row.id === 'evt_other_phone')?.payload),
    ).toContain('+15550000000');
    expect(tables.get('crmContact')?.[0]?.phone).toBeNull();
  });

  it('does not add an older consent address to the subject set', async () => {
    const { db, tables } = dbFor(consentEventSeed());
    const exported = await exportSubjectCoverage(db, CTX);
    const ids = (exported.DomainEvent ?? []).map((row) => row.id);
    expect(ids).toContain('evt_previous');
    expect(ids).not.toContain('evt_grace');
    await eraseSubjectCoverage(db, CTX);
    const note = JSON.stringify(
      tables.get('domainEvent')?.find((row) => row.id === 'evt_previous')?.payload,
    );
    expect(note).toContain(PREVIOUS_MAILBOX);
    expect(note).not.toContain(anonymizeEmail(ADA));
    expect(
      JSON.stringify(tables.get('domainEvent')?.find((row) => row.id === 'evt_grace')?.payload),
    ).toContain(GRACE);
  });

  it('replaces a superstring address in full and leaves a longer neighbor address', async () => {
    const { db, tables } = dbFor({
      attendeeConsent: [
        {
          id: 'con_super', attendeeEmail: SUPERSTRING_MAILBOX, clerkUserId: ANCHOR.clerk!, sourceIp: null,
        },
      ],
      domainEvent: [
        {
          id: 'evt_super',
          payload: {
            note: `from ${SUPERSTRING_MAILBOX} and ${ADA} but not ${NEIGHBOR_MAILBOX}`,
          },
          actorId: ANCHOR.clerk,
        },
      ],
    });
    await eraseSubjectCoverage(db, CTX);
    const payload = tables.get('domainEvent')?.find((row) => row.id === 'evt_super')?.payload as {
      note?: string;
    };
    const alias = anonymizeEmail(ADA);
    expect(payload.note).toBe(
      `from ${SUPERSTRING_MAILBOX} and ${alias} but not ${NEIGHBOR_MAILBOX}`,
    );
  });

  it('matches export and erasure when the catalog order is shuffled', async () => {
    const ctx = noInitialPhone();
    const shuffled = reversedDependencyOrder();
    expect(shuffled.map((spec) => spec.delegate).join('\n')).not.toBe(
      COVERAGE_MODELS.map((spec) => spec.delegate).join('\n'),
    );

    async function snapshot(models: readonly CoverageModel[]) {
      const phone = laterPhoneSeed();
      const consent = consentEventSeed();
      const { db, tables } = dbFor({
        ...phone,
        ...consent,
        domainEvent: [...(phone.domainEvent ?? []), ...(consent.domainEvent ?? [])],
      });
      (db.event as { findMany: () => Promise<unknown> }).findMany = async () => {
        throw new Error('event is outside this catalog run');
      };
      const needed = models.filter((spec) =>
        ['crmContact', 'attendeeConsent', 'domainEvent'].includes(spec.delegate),
      );
      const exported = await exportSubjectCoverage(db, ctx, { models: needed });
      await eraseSubjectCoverage(db, ctx, { models: needed });
      return {
        events: (exported.DomainEvent ?? []).map((row) => row.id).sort(),
        phoneNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_phone')?.payload,
        ),
        otherNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_other_phone')?.payload,
        ),
        previousNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_previous')?.payload,
        ),
        graceNote: JSON.stringify(
          tables.get('domainEvent')?.find((row) => row.id === 'evt_grace')?.payload,
        ),
        phone: tables.get('crmContact')?.[0]?.phone, consent: tables.get('attendeeConsent')?.[0]?.attendeeEmail,
      };
    }

    const forward = [...COVERAGE_MODELS];
    const natural = await snapshot(forward);
    const mixed = await snapshot(shuffled);
    expect(mixed).toEqual(natural);
    expect(natural.events).toEqual(['evt_phone', 'evt_previous']);
    expect(natural.phoneNote).toContain(LATER_PHONE);
    expect(natural.previousNote).toContain(PREVIOUS_MAILBOX);
    expect(natural.previousNote).not.toContain(anonymizeEmail(ADA));
    expect(natural.graceNote).toContain(GRACE);
    expect(natural.otherNote).toContain('+15550000000');
    expect(natural.phone).toBeNull();
    expect(natural.consent).toBe(anonymizeEmail(ADA));
  });

  it('does not select a phone-only event from a contact phone', async () => {
    const ctx = noInitialPhone();
    const seed = laterPhoneSeed();
    seed.domainEvent = (seed.domainEvent ?? []).map((row) =>
      row.id === 'evt_phone' ? { ...row, actorId: 'stranger_actor' } : row,
    );
    const { db, tables } = dbFor(seed);
    const exported = await exportSubjectCoverage(db, ctx);
    expect((exported.DomainEvent ?? []).map((row) => row.id)).not.toContain('evt_phone');
    await eraseSubjectCoverage(db, ctx);
    expect(JSON.stringify(tables.get('domainEvent')?.find((row) => row.id === 'evt_phone')?.payload)).toContain(
      LATER_PHONE,
    );
    expect(tables.get('crmContact')?.[0]?.phone).toBeNull();
  });
});

const OTHER_ADDRESSES = [
  'not-ada@example.com',
  'ada@example.com.evil',
  'xada@example.com',
  "not'ada@example.com",
  'not`ada@example.com',
  'not{ada@example.com',
  'x_ada@example.com',
  'x~ada@example.com',
  'x*ada@example.com',
  'x|ada@example.com',
  'x**ada@example.com',
  '**ada@example.com.evil**',
] as const;

function scannedNote(note: string, id: string, actorId: string | null = null): Record<string, Row[]> {
  return {
    domainEvent: [{ id: `evt_${id}`, payload: { note }, actorId }], auditLog: [{ id: `audit_${id}`, diff: { note }, ip: null, actorId }],
  };
}

describe('scanned identifiers match only as whole tokens', () => {
  it.each([
    ["'", "'"], ['`', '`'], ['{', '}'], ['[', ']'], ['(', ')'], ['<', '>'],
    ['*', '*'], ['**', '**'], ['_', '_'], ['__', '__'], ['~', '~'], ['|', '|'],
    ['"', '"'], ['', ','], ['', ';'], [' ', ' '], ['\t', '\n'],
    ['', '.'], ['', '...'], ['(', '...)'], ["'", "...'"],
  ])('redacts email bounded by %j and %j in JSON leaves and legacy receipts', async (before, after) => {
    const suffix = ' cc: not-ada@example.com and ada@example.com.evil';
    const note = `Contact ${before}${ADA}${after}${suffix}`;
    const { db, tables } = dbFor({
      domainEvent: [{ id: 'event', actorId: ANCHOR.clerk, payload: { nested: [{ note }] } }],
      auditLog: [{ id: 'legacy', action: 'data_subject.export', actorId: 'operator', diff: { nested: [{ note }] } }],
    });
    await eraseSubjectCoverage(db, CTX);
    expect.soft(tables.get('domainEvent')?.[0]?.payload).toEqual({
      nested: [{ note: `Contact ${before}${anonymizeEmail(ADA)}${after}${suffix}` }],
    });
    expect.soft(tables.get('auditLog')?.[0]).toEqual({
      id: 'legacy', action: 'data_subject.export', actorId: 'operator',
      diff: { nested: [{ note: `Contact ${before}${subjectLedgerKey(ADA)}${after}${suffix}` }] },
    });
    const pending = await harvestSubjectCoverage(db, CTX, { pendingOnly: true });
    expect(pending.idsByDelegate.domainEvent ?? []).toEqual([]);
    expect(pending.idsByDelegate.auditLog ?? []).toEqual([]);
  });

  it('preserves neighbouring addresses in a selected actor payload and excludes their legacy receipts', async () => {
    for (const mailbox of OTHER_ADDRESSES) {
      const slug = mailbox.replace(/[^a-z]+/g, '_');
      const { db, tables } = dbFor({
        domainEvent: [{ id: `evt_${slug}`, actorId: ANCHOR.clerk, payload: { note: mailbox } }],
        auditLog: [{ id: `receipt_${slug}`, actorId: 'operator', action: 'data_subject.export', diff: { note: mailbox } }],
      });
      const exported = await exportSubjectCoverage(db, CTX);
      expect(exported.DomainEvent?.map((row) => row.id), mailbox).toEqual([`evt_${slug}`]);
      expect((await harvestSubjectCoverage(db, CTX)).idsByDelegate.auditLog ?? [], mailbox).toEqual([]);
      expect(exported.AuditLog ?? [], mailbox).toEqual([]);
      await eraseSubjectCoverage(db, CTX);
      expect(tables.get('domainEvent')?.[0]?.payload, mailbox).toEqual({ note: mailbox });
      expect(tables.get('auditLog')?.[0]?.diff, mailbox).toEqual({ note: mailbox });
    }
  });

  it('exports and redacts an address when both sides are outside an address token', async () => {
    const alias = anonymizeEmail(ADA);
    const positives = [
      { note: '"ada@example.com"', expectNote: `"${alias}"` },
      { note: '<ADA@example.com>', expectNote: `<${alias}>` },
      { note: 'to: ada@example.com,', expectNote: `to: ${alias},` },
    ];
    for (const [index, item] of positives.entries()) {
      const { db, tables } = dbFor(scannedNote(item.note, `pos_${index}`, ANCHOR.clerk!));
      const exported = await exportSubjectCoverage(db, CTX);
      expect((exported.DomainEvent ?? []).map((row) => row.id), item.note).toEqual([
        `evt_pos_${index}`,
      ]);
      expect((exported.AuditLog ?? []).map((row) => row.id), item.note).toEqual([
        `audit_pos_${index}`,
      ]);
      await eraseSubjectCoverage(db, CTX);
      expect((tables.get('domainEvent')?.[0]?.payload as { note?: string }).note, item.note).toBe(
        item.expectNote,
      );
      expect((tables.get('auditLog')?.[0]?.diff as { note?: string }).note, item.note).toBe(
        item.expectNote,
      );
    }
  });

  it('does not export or erase a longer number that contains the subject phone digits', async () => {
    const longer = ['+15551212999', '15551212999', '1 (555) 121-2999'];
    for (const [index, note] of longer.entries()) {
      const { db, tables } = dbFor(scannedNote(note, `long_phone_${index}`));
      const exported = await exportSubjectCoverage(db, CTX);
      expect(exported.DomainEvent ?? [], note).toEqual([]);
      expect(exported.AuditLog ?? [], note).toEqual([]);
      await eraseSubjectCoverage(db, CTX);
      expect(tables.get('domainEvent')?.[0]?.payload, note).toEqual({ note });
      expect(tables.get('auditLog')?.[0]?.diff, note).toEqual({ note });
    }
  });

  it('redacts only the subject address when a payload also names someone else', async () => {
    const alias = anonymizeEmail(ADA);
    const note =
      'to: ada@example.com, cc: not-ada@example.com; see ada@example.com.evil and xada@example.com';
    const { db, tables } = dbFor({
      domainEvent: [
        {
          id: 'evt_both', payload: { note }, actorId: ANCHOR.clerk,
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect((exported.DomainEvent ?? []).map((row) => row.id)).toEqual(['evt_both']);
    await eraseSubjectCoverage(db, CTX);
    expect((tables.get('domainEvent')?.[0]?.payload as { note?: string }).note).toBe(
      `to: ${alias}, cc: not-ada@example.com; see ada@example.com.evil and xada@example.com`,
    );
  });

  it('redacts a request-supplied phone as a whole number and does not learn one from a contact', async () => {
    const ctx = { ...noInitialPhone(), phones: ['+15551212'] };
    const { db, tables } = dbFor({
      domainEvent: [
        {
          id: 'evt_formatted', payload: { note: 'call 1 (555) 121-2 now' }, actorId: ANCHOR.clerk,
        },
        {
          id: 'evt_beside', payload: { note: 'ref 999 call +15551212 thanks' }, actorId: ANCHOR.clerk,
        },
        {
          id: 'evt_longer', payload: { note: '+15551212999' }, actorId: ANCHOR.clerk,
        },
      ],
      crmContact: [
        {
          id: 'crm_phone', email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: '+15551212', tags: [], roleHints: [],
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, ctx);
    expect((exported.DomainEvent ?? []).map((row) => row.id).sort()).toEqual([
      'evt_beside',
      'evt_formatted',
      'evt_longer',
    ]);
    await eraseSubjectCoverage(db, ctx);
    expect(tables.get('domainEvent')?.find((row) => row.id === 'evt_formatted')?.payload).toEqual({
      note: 'call [redacted] now',
    });
    expect(tables.get('domainEvent')?.find((row) => row.id === 'evt_beside')?.payload).toEqual({
      note: 'ref 999 call [redacted] thanks',
    });
    expect(tables.get('domainEvent')?.find((row) => row.id === 'evt_longer')?.payload).toEqual({
      note: '+15551212999',
    });
  });
});

describe('DSAR export drops secrets and other people', () => {
  it('keeps Ada fields, omits secrets, and replaces another person\'s email', async () => {
    const { db, tables } = dbFor({
      pushSubscription: [
        {
          id: 'push_ada', email: ADA, endpoint: 'https://push.example/endpoint-secret', p256dh: 'p256dh-key-material', auth: 'auth-secret-material', registrationId: ANCHOR.registration,
          userAgent: 'AdaBrowser',
        },
      ],
      directoryConnectToken: [
        {
          id: 'connect_ada', registrationId: ANCHOR.registration, token: 'magic-link-claim-token', active: true, createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      cfpReviewer: [
        {
          id: 'reviewer_ada', email: ADA, name: 'Ada Lovelace', status: 'ACTIVE', inviteTokenJti: 'magic-link-jti-value',
        },
      ],
      mediaRegistration: [
        {
          id: 'media_ada', email: ADA, firstName: 'Ada', lastName: 'Lovelace', outlet: 'Analytical Engines', roleTitle: 'Correspondent', coverageIntent: 'computing', datesAttending: 'Day 1',
          status: 'SUBMITTED', accessToken: 'press-kit-token',
        },
      ],
      auditLog: [
        {
          id: 'audit_both', actorType: 'HUMAN', actorId: ANCHOR.clerk, action: 'registration.updated', entityType: 'Registration', entityId: ANCHOR.registration, ip: '9.9.9.9',
          createdAt: '2026-02-02T00:00:00.000Z',
          diff: {
            email: ADA, firstName: 'Ada', lastName: 'Lovelace', otherEmail: GRACE, otherName: 'Grace Hopper', note: 'Ada Lovelace met Grace Hopper',
          },
        },
      ],
      domainEvent: [
        {
          id: 'evt_both', name: 'registration.updated', actorType: 'HUMAN', actorId: ANCHOR.clerk, createdAt: '2026-02-03T00:00:00.000Z',
          payload: {
            email: ADA, name: 'Ada Lovelace', guestEmail: GRACE, guestName: 'Grace Hopper', note: `Ada Lovelace wrote ${ADA} and invited Grace Hopper at ${GRACE}`,
          },
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    const blob = JSON.stringify(exported);
    expect(blob).not.toContain('p256dh-key-material');
    expect(blob).not.toContain('auth-secret-material');
    expect(blob).not.toContain('https://push.example/endpoint-secret');
    expect(blob).not.toContain('magic-link-claim-token');
    expect(blob).not.toContain('magic-link-jti-value');
    expect(blob).not.toContain('press-kit-token');
    expect(blob).not.toContain(GRACE);
    expect(blob).not.toContain('Grace Hopper');
    expect(blob).not.toContain('staff_other');
    expect(blob).not.toContain('9.9.9.9');
    expect(exported.MediaRegistration?.[0]).toMatchObject({
      firstName: 'Ada', lastName: 'Lovelace', email: ADA,
    });
    expect(exported.PushSubscription?.[0]?.email).toBe(ADA);
    expect(exported.PushSubscription?.[0]?.userAgent).toBe('AdaBrowser');
    expect(exported.DirectoryConnectToken?.[0]?.active).toBe(true);
    expect(exported.CfpReviewer?.[0]).toMatchObject({ email: ADA, name: 'Ada Lovelace' });
    expect(exported.AuditLog?.[0]).toMatchObject({
      action: 'registration.updated', createdAt: '2026-02-02T00:00:00.000Z',
    });
    const auditDiff = JSON.stringify(exported.AuditLog?.[0]?.diff);
    expect(auditDiff).toContain(ADA);
    expect(auditDiff).not.toContain('Grace');
    expect(auditDiff).not.toContain('Ada Lovelace');
    expect(auditDiff).not.toContain('Lovelace');
    expect(auditDiff).not.toContain('met Grace');
    expect(auditDiff).not.toContain('staff_other');
    expect(sharedPayloadLeaves(exported.AuditLog?.[0]?.diff)).toEqual([]);
    expect(exported.DomainEvent?.[0]).toMatchObject({ name: 'registration.updated' });
    const eventPayload = JSON.stringify(exported.DomainEvent?.[0]?.payload);
    expect(eventPayload).toContain(ADA);
    expect(eventPayload).not.toContain('Grace');
    expect(eventPayload).not.toContain('Ada Lovelace');
    expect(sharedPayloadLeaves(exported.DomainEvent?.[0]?.payload)).toEqual([]);
    expect(blob).not.toContain('Grace Hopper');
    expect(blob).not.toContain(GRACE);
    expect(blob).toContain('[other person]');
    await eraseSubjectCoverage(db, CTX);
    const stored = JSON.stringify({
      diff: tables.get('auditLog')?.[0]?.diff, payload: tables.get('domainEvent')?.[0]?.payload,
    });
    expect(stored).toContain('Grace Hopper');
    expect(stored).toContain('Ada Lovelace');
    expect(stored).not.toContain(ADA);
  });
});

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
  return spec.redact.body === 'text' || spec.redact.bodyText === 'text' || spec.redact.content === 'text';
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

/** Context keys a shared payload may keep. Names are not in this set. */
function sharedContextKey(key: string): boolean {
  if (key === 'type' || key === 'action' || key === 'entityType' || key === 'actorType') return true;
  if (key === 'timestamp' || key === 'date') return true;
  return /At$/.test(key) || /Date$/.test(key);
}

function sharedPayloadLeaves(value: unknown, key: string | null = null): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => sharedPayloadLeaves(item, null));
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([child, item]) =>
      sharedPayloadLeaves(item, child),
    );
  }
  if (typeof value !== 'string') return [];
  if (value === '[other person]' || value === ADA) return [];
  if (key && sharedContextKey(key)) return [];
  if (Object.values(ANCHOR).includes(value)) return [];
  return [`${key ?? '(leaf)'}=${value}`];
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
      expect(COVERAGE_MODELS.some((spec) => spec.model === name), name).toBe(false);
      expect((ERASE_MODELS as readonly string[]).includes(name), name).toBe(false);
    }
  });
});

describe('linked multi-person rows are not erased or exported', () => {
  it("Ada's erasure leaves the CrmContactCollision incoming person unchanged", async () => {
    const collision = {
      id: 'col_ada', contactId: ANCHOR.contact!, incomingEmail: GRACE, incomingFirstName: 'Grace', incomingLastName: 'Hopper', incomingPhone: '+15559998888', incomingCompanyName: 'Navy Ships',
      incomingTags: ['admiral'],
    };
    const { db, tables } = dbFor({
      crmContact: [
        {
          id: ANCHOR.contact!, email: ADA, firstName: 'Ada', lastName: 'Lovelace', phone: null, tags: [], roleHints: [],
        },
      ],
      crmContactCollision: [collision],
    });
    attachLinked(db, tables, 'crmContactCollision', [collision]);
    const before = JSON.stringify(tables.get('crmContactCollision'));
    const exported = await exportSubjectCoverage(db, CTX);
    expect(COVERAGE_MODELS.some((spec) => spec.model === 'CrmContactCollision')).toBe(false);
    expect(exported.CrmContactCollision).toBeUndefined();
    const blob = JSON.stringify(exported);
    expect(blob).not.toContain(GRACE);
    expect(blob).not.toContain('Navy Ships');
    expect(blob).not.toContain('admiral');
    expect(blob).not.toContain('+15559998888');
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('crmContactCollision'))).toBe(before);
    expect(tables.get('crmContactCollision')?.[0]).toMatchObject({
      incomingEmail: GRACE, incomingFirstName: 'Grace', incomingLastName: 'Hopper', incomingPhone: '+15559998888', incomingCompanyName: 'Navy Ships', incomingTags: ['admiral'],
    });
  });

  it("Ada's erasure leaves other reviewers' CFP notes and author names unchanged", async () => {
    const note = {
      id: 'cfp_note_grace', submissionId: ANCHOR.cfp!, authorClerkId: 'clerk_grace', authorName: 'Grace Hopper', body: 'Grace review note',
    };
    const { db, tables } = dbFor({ cfpSubmissionNote: [note] });
    attachLinked(db, tables, 'cfpSubmissionNote', [note]);
    const before = JSON.stringify(tables.get('cfpSubmissionNote'));
    const exported = await exportSubjectCoverage(db, CTX);
    expect(COVERAGE_MODELS.some((spec) => spec.model === 'CfpSubmissionNote')).toBe(false);
    expect(exported.CfpSubmissionNote).toBeUndefined();
    expect(JSON.stringify(exported)).not.toContain('Grace Hopper');
    expect(JSON.stringify(exported)).not.toContain('Grace review note');
    await eraseSubjectCoverage(db, CTX);
    expect(JSON.stringify(tables.get('cfpSubmissionNote'))).toBe(before);
    expect(tables.get('cfpSubmissionNote')?.[0]).toMatchObject({
      authorName: 'Grace Hopper', authorClerkId: 'clerk_grace', body: 'Grace review note',
    });
  });

  it("Ada's export of a multi-person AuditLog payload drops the other person's leaves", async () => {
    const otherNumber = 424242;
    const diff = {
      type: 'registration.updated', email: ADA, otherEmail: GRACE, otherName: 'Grace Hopper', guestCount: otherNumber, otherVip: true, otherNote: null, createdAt: '2026-04-04T00:00:00.000Z',
    };
    const payload = {
      type: 'registration.updated', email: ADA, guestEmail: GRACE, guestName: 'Grace Hopper', guestCount: otherNumber, guestVip: true, guestNote: null, createdAt: '2026-04-04T00:00:00.000Z',
    };
    const { db, tables } = dbFor({
      auditLog: [
        {
          id: 'audit_multi', actorType: 'HUMAN', actorId: ANCHOR.clerk, action: 'registration.updated', entityType: 'Registration', entityId: ANCHOR.registration,
          createdAt: '2026-02-02T00:00:00.000Z',
          diff,
        },
      ],
      domainEvent: [
        {
          id: 'evt_multi', name: 'registration.updated', actorType: 'HUMAN', actorId: ANCHOR.clerk, createdAt: '2026-02-03T00:00:00.000Z',
          payload,
        },
      ],
    });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.AuditLog?.[0]?.diff).toEqual({
      type: 'registration.updated', email: ADA, otherEmail: OTHER_PERSON, otherName: OTHER_PERSON, guestCount: OTHER_PERSON, otherVip: OTHER_PERSON, otherNote: OTHER_PERSON,
      createdAt: '2026-04-04T00:00:00.000Z',
    });
    const auditBlob = JSON.stringify(exported.AuditLog);
    expect(auditBlob).toContain(ADA);
    expect(auditBlob).not.toContain(GRACE);
    expect(auditBlob).not.toContain('Grace Hopper');
    expect(auditBlob).not.toContain(String(otherNumber));
    expect(auditBlob).not.toContain('true');
    expect(exported.DomainEvent?.[0]?.payload).toEqual({
      type: 'registration.updated', email: ADA, guestEmail: OTHER_PERSON, guestName: OTHER_PERSON, guestCount: OTHER_PERSON, guestVip: OTHER_PERSON, guestNote: OTHER_PERSON,
      createdAt: '2026-04-04T00:00:00.000Z',
    });
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('auditLog')?.[0]?.diff).toEqual({
      ...diff,
      email: anonymizeEmail(ADA),
    });
    expect(tables.get('domainEvent')?.[0]?.payload).toEqual({
      ...payload,
      email: anonymizeEmail(ADA),
    });
  });
});

describe('round 15 identifier regressions', () => {
  it('selects signups by verified Clerk id despite a different email', async () => {
    const { db, tables } = dbFor({ sessionSignup: [
      { id: 'signup', email: 'alternate@example.com', clerkUserId: ANCHOR.clerk, name: 'Ada' },
      { id: 'other', email: 'alternate@example.com', clerkUserId: 'user_other', name: 'Grace' },
    ] });
    const exported = await exportSubjectCoverage(db, CTX);
    expect(exported.SessionSignup?.map((row) => row.id)).toEqual(['signup']);
    await eraseSubjectCoverage(db, CTX);
    expect(tables.get('sessionSignup')?.[0]).toMatchObject({ name: REDACTED_NAME, clerkUserId: null, email: anonymizeEmail(ADA) });
    expect(tables.get('sessionSignup')?.[1]).toEqual({
      id: 'other', email: 'alternate@example.com', clerkUserId: 'user_other', name: 'Grace',
    });
  });

  it('redacts sentence-ending email punctuation without matching domain continuations', () => {
    const text = 'Contact ada@example.com. Next: ada@example.com.evil';
    expect(redactString(text, { subjectEmail: ADA, emails: [ADA], phones: new Set(), clerk: new Set() }))
      .toBe('Contact ' + anonymizeEmail(ADA) + '. Next: ada@example.com.evil');
    expect(rewriteReceiptEmails(text, ADA))
      .toBe('Contact ' + subjectLedgerKey(ADA) + '. Next: ada@example.com.evil');
  });
});

describe('receipt scan memory boundary', () => {
  it('filters each legacy page before fetching the next page', async () => {
    const spec = COVERAGE_MODELS.find((row) => row.model === 'AuditLog')!;
    let inspected = 0;
    let reads = 0;
    const db = { auditLog: { findMany: async () => {
      reads++;
      if (reads === 2) {
        expect(inspected).toBeGreaterThanOrEqual(100);
        return [{ id: 'receipt_target', action: 'data_subject.export', diff: { email: ADA } }];
      }
      return Array.from({ length: 100 }, (_, index) => ({
        id: 'receipt_' + index, action: 'data_subject.export',
        get diff() { inspected++; return { email: GRACE }; },
      }));
    } } };
    const harvest = await harvestSubjectCoverage(db, CTX, { models: [spec] });
    expect(harvest.idsByDelegate.auditLog).toEqual(['receipt_target']);
  });
});


const ADDED_SELECTORS = [
  ['broadcastRecipient', 'phone', 'phone'],
  ['commPreference', 'phone', 'phone'], ['commPreference', 'clerkUserId', 'clerk'],
  ['volunteerSignup', 'phone', 'phone'], ['volunteerSignup', 'clerkUserId', 'clerk'],
  ['cfpReviewer', 'clerkUserId', 'clerk'],
  ['speakerApplicant', 'clerkUserId', 'clerk'],
  ['vendor', 'contactPhone', 'phone'], ['crmContact', 'phone', 'phone'],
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
  it('exports a row matching only this identifier and excludes the other person', async () => {
    expect(spec.ownership).toBe('owned');
    const { db } = seed();
    const bundle = await exportSubjectCoverage(db, CTX);
    expect(bundle[spec.model]?.map((row) => row.id)).toEqual(['own']);
  });
  it('erases the owned row including its alternate mailbox and leaves the other person intact', async () => {
    const { db, tables, other } = seed();
    await eraseSubjectCoverage(db, CTX);
    const own = tables.get(delegate)!.find((row) => row.id === 'own')!;
    expect(own[field]).toBeNull();
    for (const email of spec.email ?? []) expect(isAnonymizedEmail(String(own[email]))).toBe(true);
    expect(tables.get(delegate)!.find((row) => row.id === 'other')).toEqual(other);
    const rerun = await harvestSubjectCoverage(db, CTX);
    expect(rerun.idsByDelegate[delegate]).toContain('own');
    expect(await eraseSubjectCoverage(db, CTX)).toBe(0);
  });
});


it('keeps case-variant Clerk and record ids in token detection and redaction', () => {
  const bag = { subjectEmail: ADA, emails: [ADA], phones: new Set<string>(), clerk: new Set(['user_AbC']), ids: ['rec_AbC'] };
  expect(valueMentionsSubject('assigned to user_abc and rec_abc', [], [], ['user_AbC', 'rec_AbC'])).toBe(false);
  expect(redactString('user_abc rec_abc user_AbC rec_AbC ADA@example.com', bag))
    .toBe(`user_abc rec_abc [redacted] [redacted] ${anonymizeEmail(ADA)}`);
});
it('merges colliding receipt keys without losing evidence and is stable on rerun', () => {
  const receipt = { 'Ada@example.com': { request: 'first' }, 'ada@example.com': { request: 'second' } };
  const next = rewriteReceiptEmails(receipt, ADA);
  expect(next).toEqual({ [subjectLedgerKey(ADA)]: [{ request: 'first' }, { request: 'second' }] });
  expect(rewriteReceiptEmails(next, ADA)).toEqual(next);
  expect(rewriteReceiptEmails({ 'Ada@example.com': 'same', 'ada@example.com': 'same' }, ADA))
    .toEqual({ [subjectLedgerKey(ADA)]: ['same', 'same'] });
  expect(rewriteReceiptEmails({ [ADA]: { request: 'single' } }, ADA))
    .toEqual({ [subjectLedgerKey(ADA)]: { request: 'single' } });
});
it('exports the supplied phone with parentheses around its area code', async () => {
  const { db } = dbFor({ domainEvent: [{ id: 'phone', actorId: ANCHOR.clerk, payload: { phone: '(415) 555-0123', longer: '(415) 555-01234' } }] });
  const result = await exportSubjectCoverage(db, { ...CTX, phones: ['4155550123'] });
  expect(result.DomainEvent?.[0]?.payload).toEqual({ phone: '(415) 555-0123', longer: OTHER_PERSON });
});


it('uses C collation on both sides of the alias prefix range expression', () => {
  const query = lowerEmailPrefixIdsSql('VolunteerProfile', 'email', 'erased+abc.');
  expect(query.sql).toContain('lower("email") COLLATE "C" >=');
  expect(query.sql).toContain('lower("email") COLLATE "C" <');
  expect(query.values).toEqual(['erased+abc.', 'erased+abc/']);
});


it('preserves the existing request phone threshold before comparing normalized columns', () => {
  expect(subjectPhoneDigits(' 1234 ')).toBeNull();
  expect(subjectPhoneDigits(' +1234 ')).toBe('1234');
  expect(phoneValueMatches('1234', ['+1234'])).toBe(true);
  expect(phoneValueMatches('1234', ['1234'])).toBe(false);
  expect(phoneValueMatches('+12345', ['+1234'])).toBe(false);
});


it.each([
  ['bound account', CTX],
  ['contact email', { ...CTX, subjectEmail: GRACE, clerkIds: [], phones: [] }],
  ['contact phone', { ...CTX, subjectEmail: 'other-address@example.com', clerkIds: [], phones: ['+15559999'] }],
])('excludes a Sponsor company for its %s when the bound account and contact differ', async (_label, context) => {
  const sponsor = { id: 'company', clerkUserId: ANCHOR.clerk, companyName: 'Engines',
    contactName: 'Grace Hopper', contactEmail: GRACE, contactPhone: '+15559999',
    linkedinUrl: 'https://example.com/grace', xHandle: 'grace' };
  const { db, tables } = dbFor({ sponsor: [sponsor] });
  attachLinked(db, tables, 'sponsor', [sponsor]);
  expect((await exportSubjectCoverage(db, context)).Sponsor).toBeUndefined();
  await eraseSubjectCoverage(db, context);
  expect(tables.get('sponsor')).toEqual([sponsor]);
});


it('does not renew the watchdog deadline when claiming a plaintext PROCESSING ledger row', async () => {
  const original = { id: 'stalled', subjectEmail: ADA, status: 'PROCESSING', type: 'ERASURE', updatedAt: new Date('2026-01-01') };
  let stored = { ...original };
  const db = { dataSubjectRequest: {
    findMany: async () => [{ ...stored }],
    update: async ({ data }: { data: { subjectEmail: string; updatedAt?: Date } }) => {
      stored = { ...stored, ...data, updatedAt: data.updatedAt ?? new Date() };
      return stored;
    },
  } };
  await claimSubjectLedger(db, ADA);
  expect(stored.updatedAt).toEqual(original.updatedAt);
  expect(stored.subjectEmail).toBe(subjectLedgerKey(ADA));
});


it('exports verified Clerk-only reporter authorship while masking foreign identifiers', async () => {
  const { db } = dbFor({ bugReport: [{ id: 'clerk_report', reporterEmail: GRACE,
    reporterClerkId: ANCHOR.clerk, reporterName: 'Ada Lovelace',
    title: 'My crash', description: 'Contact grace@example.com or +15559999000',
  }] });
  const bundle = await exportSubjectCoverage(db, CTX);
  expect(bundle.BugReport).toEqual([expect.objectContaining({
    id: 'clerk_report', reporterName: 'Ada Lovelace', title: 'My crash',
    description: 'Contact [other-email] or [other-phone]', reporterEmail: OTHER_PERSON,
  })]);
});

it('detects and redacts ordinary JSON keys without losing colliding entries', async () => {
  const alias = anonymizeEmail(ADA);
  const diff = { [ADA]: 'one', 'ADA@example.com': 'two', [alias]: 'existing', [GRACE]: 'untouched' };
  expect(valueMentionsSubject(diff, [ADA], [])).toBe(true);
  const { db, tables } = dbFor({ auditLog: [{ id: 'keyed', actorId: ANCHOR.clerk, action: 'profile.changed', diff }] });
  expect((await harvestSubjectCoverage(db, CTX, { pendingOnly: true })).idsByDelegate.auditLog).toContain('keyed');
  await eraseSubjectCoverage(db, CTX);
  const stored = tables.get('auditLog')![0].diff;
  expect(stored).toEqual({ [alias]: ['one', 'two', 'existing'], [GRACE]: 'untouched' });
  expect(valueMentionsSubject(stored, [ADA], [])).toBe(false);
});
