/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
import { database } from './erasure-pass-fixture';
import { specs as policies } from '../helpers/data-subject-export-db';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eraseDataSubject, exportDataSubject, type DataSubjectTransactionalDb } from '@/lib/data-subject-rights';
import { anonymizeEmail, legacyAnonymizeEmail, subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { DATA_SUBJECT_PROCESS_ACTIONS } from '@/lib/data-subject-rights/email-lookup';
import { findSubjectVolunteerProfiles } from '@/lib/data-subject-rights/volunteers';

afterEach(() => vi.unstubAllEnvs());

function processActionLiterals(source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && (DATA_SUBJECT_PROCESS_ACTIONS as readonly string[]).includes(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('writer.ts', source, ts.ScriptTarget.Latest, true));
  return found;
}

const email = 'ada@example.com';
const name = 'Ada Lovelace';
const phone = '+15551234567';
function emptyDb() {
  const records: object[] = [];
  const delegate = { findMany: async () => [], updateMany: async () => ({ count: 0 }) };
  const db = {
    ...Object.fromEntries(policies.map(p => [p.delegate, delegate])),
    $queryRaw: async () => [],
    dataSubjectRequest: {
      findMany: async () => [],
      findUnique: async ({ where }: { where: { id?: string } }) => where.id ? { id: where.id, updatedAt: new Date(), ...records[0] } : null,
      updateMany: async ({ data }: { data: object }) => { records.push(data); return { count: 1 }; },
      create: async ({ data }: { data: object }) => { records.push(data); return { id: 'request_1', updatedAt: new Date(), ...data }; },
      update: async ({ data }: { data: object }) => { records.push(data); return data; },
    },
    auditLog: { findMany: async () => [], create: async ({ data }: { data: object }) => { records.push(data); return data; } },
    $transaction: async (fn: (tx: unknown) => unknown) => {
      return fn(db);
    },
  };
  return { db: db as unknown as DataSubjectTransactionalDb, records };
}

describe('keyed process evidence', () => {
  it.each(['erase', 'export'] as const)('%s never writes plaintext subject identifiers to bookkeeping', async operation => {
    const state = database();
    const { db, records } = operation === 'erase' ? { db: state.db, records: state.rows('dataSubjectRequest') } : emptyDb();
    const input = { subjectEmail: email, requestedByClerkId: 'user_operator', confirm: true as const };
    await (operation === 'erase' ? eraseDataSubject(db, input) : exportDataSubject(db, input));
    if (operation === 'erase') records.push(...state.rows('auditLog'), ...state.rows('domainEvent'));
    expect(records.length).toBeGreaterThan(1);
    for (const record of records) {
      for (const identifier of [email, name, phone]) expect(JSON.stringify(record)).not.toContain(identifier);
    }
    expect(records[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email) });
  });
  it('never copies a failed erasure error into the ledger', async () => {
    const state = database();
    state.control.onAttempt = attempt => { if (attempt === 2) throw new Error(`${email} ${name} ${phone}`); };
    await expect(eraseDataSubject(state.db, { subjectEmail: email, requestedByClerkId: 'user_operator', confirm: true })).rejects.toThrow('ERASURE_FAILED');
    expect(state.rows('dataSubjectRequest')).toHaveLength(1);
    expect(state.rows('dataSubjectRequest')[0]).toMatchObject({ status: 'FAILED', notes: 'ERASURE_FAILED', activeErasureKey: null });
    for (const identifier of [email, name, phone]) expect(JSON.stringify(state.rows('dataSubjectRequest'))).not.toContain(identifier);
    expect(state.rows('domainEvent')).toEqual([]);
  });
  it('uses the keyed public alias and recognizes both volunteer generations', async () => {
    const api = await import('@/lib/data-subject-rights');
    expect(api.anonymizeEmail(email)).toBe(anonymizeEmail(email));
    const rows = [legacyAnonymizeEmail(email), anonymizeEmail(email), legacyAnonymizeEmail(email).replace('@', '.1234567890abcdef@'), anonymizeEmail(email).replace('@', '.1234567890abcdef@')].map((value, i) => ({ id: `profile_${i}`, email: value, emailNormalized: value }));
    const db = { volunteerProfile: { findMany: vi.fn(async () => rows) } };
    expect(await findSubjectVolunteerProfiles(db as never, email)).toEqual(rows);
  });
  it('keeps writers, candidate query and both partial indexes on one action list', () => {
    for (const file of ['src/lib/data-subject-rights/erasure-pass.ts', 'src/lib/data-subject-rights/export.ts', 'src/lib/data-subject-rights/requests.ts', 'src/lib/data-subject-rights/receipts.ts', 'src/inngest/data-subject-request-watchdog.ts']) {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain('PROCESS_ACTION');
      expect(processActionLiterals(source), file).toEqual([]);
    }
    for (const number of [1, 2]) {
      const sql = readFileSync(`prisma/migrations/2026112719100${number}_dsar_receipt_tokens_${number}/migration.sql`, 'utf8');
      expect([...sql.matchAll(/'data_subject\.[a-z_]+'/g)].map(match => match[0].slice(1, -1))).toEqual([...DATA_SUBJECT_PROCESS_ACTIONS]);
    }
    expect(readFileSync('src/lib/data-subject-rights/email-lookup.ts', 'utf8')).toContain('DATA_SUBJECT_PROCESS_ACTIONS.map');
  });
});

it('rejects oversized receipt tokens, arbitrary evidence and invalid counts', async () => {
  const { processReceipt, processActor } = await import('@/lib/data-subject-rights/receipts');
  const input = { subjectEmail: email, requestId: 'request_1', status: 'COMPLETED' as const };
  for (const requestId of ['x'.repeat(10_000), email, phone]) {
    expect(() => processReceipt({ ...input, requestId })).toThrow();
  }
  expect(() => processReceipt({ ...input, name } as never)).toThrow();
  expect(() => processReceipt({ ...input, counts: { registrationCount: -1 } })).toThrow();
  for (const actor of [email, name, phone, 'user_' + 'x'.repeat(255)]) expect(() => processActor(actor)).toThrow();
  const receipt = processReceipt({ ...input, counts: { registrationCount: 3 } });
  expect(receipt).toEqual({ subjectKey: subjectLedgerKey(email), requestId: 'request_1', status: 'COMPLETED', counts: { registrationCount: 3 } });
});

it('keeps an alias input exact in the public erasure result', async () => {
  const alias = anonymizeEmail(email);
  const { db } = database();
  const result = await eraseDataSubject(db, { subjectEmail: alias, requestedByClerkId: 'user_operator', confirm: true });
  expect(result.anonymizedEmail).toBe(alias);
});


it.each(["'", '"', '`'])('detects inline process action literals quoted with %s', quote => {
  for (const action of DATA_SUBJECT_PROCESS_ACTIONS) expect(processActionLiterals(`const action = ${quote}${action}${quote};`)).toEqual([action]);
});

it('keeps failed export bookkeeping free of plaintext identifiers and raw errors', async () => {
  const { db, records } = emptyDb();
  (db as unknown as { $queryRaw: unknown }).$queryRaw = vi.fn().mockRejectedValue(new Error(`${email} ${name} ${phone}`));
  await expect(exportDataSubject(db, { subjectEmail: email, requestedByClerkId: null })).rejects.toThrow(/^EXPORT_FAILED$/);
  expect(records).toEqual([
    expect.objectContaining({ subjectEmail: subjectLedgerKey(email), status: 'PROCESSING' }),
    expect.objectContaining({ status: 'FAILED', notes: 'EXPORT_FAILED' }),
  ]);
  for (const identifier of [email, name, phone]) expect(JSON.stringify(records)).not.toContain(identifier);
});

it.each(['erase', 'export'] as const)('%s fails before writing when the key is missing', async operation => {
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  const { db, records } = emptyDb();
  const input = { subjectEmail: email, requestedByClerkId: null, confirm: true as const };
  await expect(operation === 'erase' ? eraseDataSubject(db, input) : exportDataSubject(db, input)).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
  expect(records).toEqual([]);
});

it.each([{ unknownCount: 1 }, { registrationCount: 1.5 }])('rejects unknown or noninteger counts %j', async counts => {
  const { processReceipt } = await import('@/lib/data-subject-rights/receipts');
  expect(() => processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'COMPLETED', counts } as never)).toThrow();
});

it.each([{ status: 'PROCESSING' }, { pass: 1 }, { verifiedAt: '2026-11-29T00:00:00.000Z' }, { reason: 'VERIFIED' }])('rejects unused verification evidence %j', async evidence => {
  const { processReceipt } = await import('@/lib/data-subject-rights/receipts');
  expect(() => processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'COMPLETED', ...evidence } as never)).toThrow();
});
