/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { database, fields, policies } from './erasure-pass-fixture';
import { exportDatabase, exportRow, specs } from '../helpers/data-subject-export-db';
import { Prisma } from '@prisma/client';
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(), findVerifiedEmailsForUser: vi.fn() }));
import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';
import { createErasureRequest, DSAR_STALE_PROCESSING_MS } from '@/lib/data-subject-rights/requests';
import { accountErasureKey, anonymizeEmail, isFixedRequestNote, rewriteDiscoveredLedger, subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { erasureSuccessToast } from '@/app/(admin)/organizer/compliance/data-requests/erasure-toast';
import type { DataSubjectTransactionalDb } from '@/lib/data-subject-rights/subject';
import { canonicalReceiptDelta, processReceipt } from '@/lib/data-subject-rights/receipts';
import { eraseDataSubject, exportDataSubject } from '@/lib/data-subject-rights';
const email = 'ada@example.com';
const input = { subjectEmail: email, requestedByClerkId: 'user_operator' };
const context = { subjectEmail: email, requestIds: ['request_1'] };
type Row = Record<string, unknown> & { id: string; subjectEmail: string; status: string; type: string; updatedAt: Date };
function ledger() {
  const rows: Row[] = [], receipts: object[] = [];
  let transactions = Promise.resolve();
  let inTransaction = false, beforeTransaction = () => {};
  const dataSubjectRequest = { ...table(rows, true),
    findUnique: async ({ where }: { where: Record<string, unknown> }) => rows.find(row => matches(row, where)) ?? null,
    create: async ({ data }: { data: Row }) => {
      if (data.activeErasureKey && rows.some(row => row.activeErasureKey === data.activeErasureKey)) throw { code: 'P2002' };
      const row = { ...data, id: `request_${rows.length}`, requestedAt: new Date(), updatedAt: new Date() };
      rows.push(row); return row;
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
      const row = rows.find(row => matches(row, where));
      if (!row) throw { code: 'P2025' };
      Object.assign(row, { updatedAt: new Date() }, data); return row;
    },
  };
  const db = { ...emptyProductTables(), dataSubjectRequest, auditLog: { findMany: async () => [], create: async ({ data }: { data: object }) => { receipts.push(data); } },
    $transaction: (fn: (tx: unknown) => unknown, options?: { isolationLevel?: string }) => {
      const result = transactions.then(async () => {
        beforeTransaction();
        const snapshot = { rows: structuredClone(rows), receiptCount: receipts.length };
        inTransaction = true;
        try { return await fn(options?.isolationLevel === 'RepeatableRead' ? { ...db, $queryRaw: async () => [] } : db); } catch (error) { rows.splice(0, rows.length, ...snapshot.rows); receipts.splice(snapshot.receiptCount); throw error; }
        finally { inTransaction = false; }
      });
      transactions = result.then(() => {}, () => {});
      return result;
    } };
  return { db: db as unknown as DataSubjectTransactionalDb, dataSubjectRequest, rows, receipts, inTransaction: () => inTransaction, before: (fn: () => void) => { beforeTransaction = fn; } };
}
function catalogState(seed: Record<string, Array<Record<string, unknown> & { id: string }>> = {}) {
  const state = database();
  for (const [delegate, rows] of Object.entries(seed)) {
    const model = policies.find(spec => spec.delegate === delegate)!.model;
    for (const row of rows) for (const names of Object.values(fields[model])) for (const name of names.split(' ')) if (!(name in row)) row[name] = null;
    state.rows(delegate).push(...rows);
  }
  return { ...state, rows: state.rows('dataSubjectRequest'), receipts: state.rows('auditLog') };
}
const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean => Object.entries(where).every(([key, value]) => {
  if (key === 'AND') return (value as Record<string, unknown>[]).every(item => matches(row, item));
  if (key === 'OR') return (value as Record<string, unknown>[]).some(item => matches(row, item));
  if (value instanceof Date) return row[key] instanceof Date && (row[key] as Date).getTime() === value.getTime();
  if (value && typeof value === 'object') {
    const filter = value as { in?: string[]; notIn?: string[]; equals?: string };
    return (filter.in !== undefined || filter.notIn !== undefined || filter.equals !== undefined) && (!filter.in || filter.in.includes(String(row[key]))) && (!filter.notIn || !filter.notIn.includes(String(row[key]))) &&
      (filter.equals === undefined || String(row[key]).toLowerCase() === filter.equals.toLowerCase());
  }
  return row[key] === value;
});
const table = (rows: Record<string, unknown>[], timestamp = false) => ({
  findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter(row => matches(row, where)).map(row => structuredClone(row)),
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
    const selected = rows.filter(row => matches(row, where));
    selected.forEach(row => Object.assign(row, timestamp ? { updatedAt: new Date() } : {}, data)); return { count: selected.length };
  },
});
async function admitStaleClaim() {
  await createErasureRequest(state.db, input);
  state.rows[0].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
}
function expectLedger(rows: number | unknown[]) {
  if (typeof rows === 'number') expect(state.rows).toHaveLength(rows);
  else expect(state.rows).toEqual(rows);
  expect(state.receipts).toEqual([]);
}
async function expectRefusal(request: Promise<unknown>, rows: number | unknown[], message: string | RegExp) {
  await expect(request).rejects.toThrow(message); expectLedger(rows);
}
let state: ReturnType<typeof ledger>;
beforeEach(() => {
  state = ledger();
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([email, 'other@example.com', anonymizeEmail(email)]);
});
afterEach(() => vi.unstubAllEnvs());
it('two verified addresses contend on one account claim', async () => {
  const results = await Promise.allSettled([createErasureRequest(state.db, input), createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(state.rows).toHaveLength(1); expect(state.rows[0].activeErasureKey).not.toBe(state.rows[0].subjectEmail);
  const winner = results.findIndex(result => result.status === 'fulfilled');
  expect(results[winner]).toMatchObject({ value: { activeErasureKey: accountErasureKey('user_subject'), verifiedClerkIds: ['user_subject'] } });
  expect(state.rows[0].subjectEmail).toBe(subjectLedgerKey(winner === 0 ? email : 'other@example.com'));
  expect(JSON.stringify(state.rows)).not.toContain('user_subject');
});
it.each([false, true].flatMap(reverse => ['PROCESSING', 'COMPLETED', 'UNRELATED'].map(status => ({ reverse, status }))))('checks committed mailbox claims without provider ownership: $reverse / $status', async ({ reverse, status }) => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(reverse ? [] : ['user_subject']);
  await createErasureRequest(state.db, input);
  expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), activeErasureKey: reverse ? subjectLedgerKey(email) : accountErasureKey('user_subject') });
  if (status === 'COMPLETED') Object.assign(state.rows[0], { status, activeErasureKey: null });
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(reverse ? ['user_subject'] : []);
  if (status === 'UNRELATED') vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(['other@example.com']);
  const before = structuredClone(state.rows);
  const admission = createErasureRequest(state.db, { ...input, subjectEmail: status === 'UNRELATED' ? 'other@example.com' : email });
  const result = await admission.then(() => null, error => error);
  expect(state.rows.filter(row => row.status === 'PROCESSING')).toHaveLength(status === 'UNRELATED' ? 2 : 1);
  if (status === 'PROCESSING') { expect(result).toEqual(new Error('An erasure request is already processing for this subject')); expectLedger(before); }
  else { expect(result).toBeNull(); expect(state.rows).toHaveLength(2); expect(state.rows[0]).toEqual(before[0]); }
});
it('checks verified mailbox overlap even when the provider account ID is unsupported', async () => {
  await createErasureRequest(state.db, input);
  const before = structuredClone(state.rows);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['provider_subject']);
  const result = await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' }).then(() => null, error => error);
  expect(state.rows.filter(row => row.status === 'PROCESSING')).toHaveLength(1);
  expect(result).toEqual(new Error('An erasure request is already processing for this subject'));
  expectLedger(before);
});
it.each([{ owners: [] }, { owners: ['user_one', 'user_two'] }])('handles authoritative empty or ambiguous ownership: $owners', async ({ owners }) => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(owners);
  if (owners.length === 0) {
    await createErasureRequest(state.db, input);
    expect(state.rows[0].activeErasureKey).toBe(subjectLedgerKey(email));
  } else {
    await expectRefusal(createErasureRequest(state.db, input), [], 'Ambiguous verified subject ownership');
  }
});
it.each(['PROCESSING', 'COMPLETED', 'UNRELATED', 'LEGACY', 'LEGACY_KEYED', 'LEGACY_RELEASED', 'LEGACY_UNRELATED'])('checks an earlier address claim after provider verification changes: %s', async status => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]);
  await createErasureRequest(state.db, input);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  expect(state.rows[0].activeErasureKey).toBe(subjectLedgerKey(email));
  if (status.startsWith('LEGACY')) Object.assign(state.rows[0], { subjectEmail: status === 'LEGACY_KEYED' ? subjectLedgerKey(email) : '  ADA@EXAMPLE.COM  ', activeErasureKey: null });
  if (status === 'COMPLETED' || status === 'LEGACY_RELEASED') Object.assign(state.rows[0], { status: 'COMPLETED', activeErasureKey: null });
  if (status === 'UNRELATED' || status === 'LEGACY_UNRELATED') vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(['other@example.com']);
  const before = structuredClone(state.rows);
  const second = createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
  if (['PROCESSING', 'LEGACY', 'LEGACY_KEYED'].includes(status)) {
    await expectRefusal(second, before, 'An erasure request is already processing for this subject');
  } else {
    await second;
    expect(state.rows).toHaveLength(2);
    expect(state.rows[1].activeErasureKey).toMatch(/^dsa1\./);
  }
});
it.each([{ addresses: null }, { addresses: [] }, { addresses: ['other@example.com'] }, { addresses: ['not-an-email'] }, ...['not-an-email', 'a@', '@example.com', 'a\r\n@example.com', `${'a'.repeat(250)}@example.com`].map(address => ({ addresses: [email, address] }))])('refuses unverifiable account mailboxes before admission: %s', async ({ addresses }) => {
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(addresses as string[]);
  await expectRefusal(createErasureRequest(state.db, input), [], 'Invalid verified subject ownership');
});
it('blocks another mailbox after the processing subject moves to a different verified account', async () => {
  await createErasureRequest(state.db, input);
  const before = structuredClone(state.rows);
  expect(before[0]).toMatchObject({ status: 'PROCESSING', subjectEmail: subjectLedgerKey(email) });
  expect(before[0].activeErasureKey).toMatch(/^dsa1\./);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_new_account']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([email, 'other@example.com']);
  await expectRefusal(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' }), before, 'An erasure request is already processing for this subject');
  Object.assign(state.rows[0], { status: 'COMPLETED', activeErasureKey: null });
  await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
  expect(state.rows).toHaveLength(2);
  expect(state.rows[1].activeErasureKey).not.toBe(before[0].activeErasureKey);
});
it('checks the pre-verification address claim in the admission transaction', async () => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]);
  await createErasureRequest(state.db, input);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  const checks: boolean[] = [];
  const read = state.dataSubjectRequest.findMany;
  vi.spyOn(state.dataSubjectRequest, 'findMany').mockImplementation(args => {
    if (args.where.status === 'PROCESSING') checks.push(state.inTransaction());
    return read(args);
  });
  await expectRefusal(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' }), 1, 'An erasure request is already processing for this subject');
  expect(checks.length).toBeGreaterThan(0);
  expect(checks.every(Boolean)).toBe(true);
});
it.each([false, true])('rechecks an account admitted before a delayed address admission: completed=%s', async completed => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockImplementationOnce(async () => {
    // A's unverified lookup is in flight when verification changes and B wins admission.
    await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
    if (completed) Object.assign(state.rows[0], { status: 'COMPLETED', activeErasureKey: null });
    return [];
  });
  const delayed = createErasureRequest(state.db, input);
  if (completed) {
    await delayed;
    expect(state.rows).toHaveLength(2);
    expect(state.rows[1].activeErasureKey).toBe(accountErasureKey('user_subject'));
  } else {
    await expectRefusal(delayed, 1, 'An erasure request is already processing for this subject');
    expect(state.rows[0].activeErasureKey).toMatch(/^dsa1\./);
  }
  expect(state.receipts).toEqual([]);
});
it('missing key, provider failure and invalid actor write nothing', async () => {
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  await expectRefusal(createErasureRequest(state.db, input), [], /DATA_SUBJECT_ERASURE_KEY/);
  vi.unstubAllEnvs();
  vi.mocked(findUserIdsWithVerifiedEmail).mockRejectedValueOnce(new Error('provider unavailable'));
  await expect(createErasureRequest(state.db, input)).rejects.toThrow();
  await expectRefusal(createErasureRequest(state.db, { ...input, requestedByClerkId: email }), [], 'Invalid process operator identifier');
});
it.each([null, '', 'unknown'])('rejects an unavailable actor before new erasure admission: %s', async requestedByClerkId => {
  state.rows.push({ id: 'old', subjectEmail: email, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: null,
    updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) });
  const before = structuredClone(state.rows);
  await expectRefusal(createErasureRequest(state.db, { ...input, requestedByClerkId }), before, 'Invalid process operator identifier');
});
it.each([null, '', 'unknown'].flatMap(requestedByClerkId => [false, true].map(keyed => ({ requestedByClerkId, keyed }))))('preserves historical unknown-actor fallback during ledger rewrite: %s', async ({ requestedByClerkId, keyed }) => {
  state.rows.push({ id: 'old', subjectEmail: keyed ? subjectLedgerKey(email) : email, notes: 'Erasure in progress', resultUrl: null, type: 'ERASURE', status: 'COMPLETED', updatedAt: new Date(), requestedByClerkId });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
  await createErasureRequest(state.db, input);
  expect(state.rows[1]).toMatchObject({ requestedByClerkId: 'user_operator', status: 'PROCESSING' });
});
it('retires a stale account claim under another address and preserves its ledger key', async () => {
  await admitStaleClaim();
  const oldKey = state.rows[0].subjectEmail;
  await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', activeErasureKey: null, subjectEmail: oldKey });
  expect(state.rows[1].activeErasureKey).not.toBeNull();
  expect(state.receipts).toHaveLength(1);
  for (const identifier of [email, 'other@example.com', 'Ada Lovelace', '+15551234567']) {
    expect(JSON.stringify([...state.rows, ...state.receipts])).not.toContain(identifier);
  }
});
it('refuses takeover when progress advances after stale discovery', async () => {
  await admitStaleClaim();
  state.before(() => { state.rows[0].updatedAt = new Date(); });
  await expectRefusal(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' }), 1, /processing/);
  expect(state.rows[0].status).toBe('PROCESSING');
});
it('housekeeping removes legacy notes and export pointers without renewing progress', async () => {
  const stamp = new Date('2026-01-01T00:00:00Z');
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: stamp, notes: 'Ada Lovelace +15551234567', resultUrl: 'https://example.com/ada@example.com' });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), updatedAt: stamp, resultUrl: null });
  for (const value of ['Ada Lovelace', '+15551234567']) expect(JSON.stringify(state.rows)).not.toContain(value);
});
it('canonicalizes attributable historical evidence and refuses foreign or unknown shapes', async () => {
  const row = { id: 'audit_1', action: 'data_subject.erasure', actorType: 'HUMAN', actorId: 'user_operator', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date(), ip: '127.0.0.1', diff: { subjectEmail: email, registrationsUpdated: 2, detail: { [email]: 'Ada Lovelace +15551234567' } } };
  const delta = canonicalReceiptDelta('AuditLog', row, context);
  expect(delta).toMatchObject({ ip: null, diff: { subjectKey: subjectLedgerKey(email), requestId: 'request_1', counts: { registrationsUpdated: 2 } } });
  expect(JSON.stringify(delta)).not.toContain(email);
  expect(JSON.stringify(delta)).not.toContain('Ada Lovelace');
  expect(canonicalReceiptDelta('AuditLog', { ...row, ...delta }, context)).toEqual({});
  for (const diff of [{ ...row.diff, subjectEmail: 'bob@example.com' }, { ...row.diff, detail: { 'bob@example.com': 'neighbor' } }, { mystery: email }]) {
    expect(() => canonicalReceiptDelta('AuditLog', { ...row, diff }, context)).toThrow();
  }
  expect(() => canonicalReceiptDelta('AuditLog', { ...row, actorId: email }, context)).toThrow();
});
it('a retired worker neither writes product rows nor replaces retirement evidence in catch', async () => {
  const state = catalogState();
  const retiredAt = new Date('2026-02-02T00:00:00Z');
  state.control.onAttempt = () => { if (state.rows[0]) Object.assign(state.rows[0], { status: 'FAILED', activeErasureKey: null, updatedAt: retiredAt, notes: 'retirement evidence' }); };
  await expect(eraseDataSubject(state.db, { ...input, confirm: true })).rejects.toEqual(new Error('ERASURE_FAILED'));
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', activeErasureKey: null, updatedAt: retiredAt, notes: 'retirement evidence' });
  expect(state.receipts).toEqual([]);
});
it('canonical DomainEvent evidence preserves dispatch state and refuses invalid timestamps', async () => {
  const row = { id: 'event_1', name: 'data_subject.export', actorType: 'HUMAN', actorId: 'user_operator', createdAt: new Date(), dispatchedAt: new Date(), payload: { requestId: 'request_1', subjectEmail: email, name: 'Ada Lovelace', phone: '+15551234567', registrationCount: 1 } };
  const delta = canonicalReceiptDelta('DomainEvent', row, context);
  expect(Object.keys(delta)).toEqual(['payload']);
  expect(JSON.stringify(delta)).not.toContain('Ada Lovelace');
  expect(canonicalReceiptDelta('DomainEvent', { ...row, ...delta }, context)).toEqual({});
  expect(() => canonicalReceiptDelta('DomainEvent', { ...row, createdAt: new Date(NaN) }, context)).toThrow();
});
it('missing key blocks both public operations without touching bookkeeping', async () => {
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  await expect(eraseDataSubject(state.db, { ...input, confirm: true })).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
  await expectRefusal(exportDataSubject(state.db, input), [], /DATA_SUBJECT_ERASURE_KEY/);
});
it('refuses malformed historical claim evidence before admitting another request', async () => {
  state.rows.push({ id: 'old', subjectEmail: email, type: 'UNKNOWN', status: 'PROCESSING', updatedAt: new Date(NaN) });
  await expectRefusal(createErasureRequest(state.db, input), 1, /historical/);
});
const emptyProductTables = () => ({ ...Object.fromEntries([...specs.filter(p => p.delegate !== 'auditLog').map(p => p.delegate), 'volunteerWaiverAcceptance'].map(key => [key, table([])])) });
it('export receipt failure rolls completion back and stores only a fixed failure reason', async () => {
  Object.assign(state.db, { auditLog: { findMany: async () => [], create: async () => { throw new Error('Ada Lovelace +15551234567'); } } });
  await expect(exportDataSubject(state.db, input)).rejects.toThrow(/^EXPORT_FAILED$/);
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', notes: 'EXPORT_FAILED' });
  expect(JSON.stringify(state.rows)).not.toContain('Ada Lovelace');
  expect(state.receipts).toEqual([]);
});
it('export completion and catch preserve a concurrently retired request', async () => {
  state.before(() => { if (state.rows[0]) Object.assign(state.rows[0], { status: 'FAILED', notes: 'retired', activeErasureKey: null }); });
  await expect(exportDataSubject(state.db, input)).rejects.toThrow(/^EXPORT_FAILED$/);
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', notes: 'retired' });
  expect(state.receipts).toEqual([]);
});
it.each([false, true])('registration-linked account is erased only with verified ownership: %s', async verified => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(verified ? ['user_foreign'] : []);
  const registration = { id: 'reg_1', email, clerkUserId: 'user_foreign', firstName: 'Ada', lastName: 'Lovelace', phone: null, emailVerifyTokenHash: null, phoneVerifyCodeHash: null, answers: [] };
  const neighbor = { ...registration, id: 'reg_neighbor', email: 'bob@example.com' };
  const foreign = { id: 'cfp_1', email: 'bob@example.com', clerkUserId: 'user_foreign', firstName: 'Bob', lastName: 'Neighbor' };
  const state = catalogState({ registration: [registration, neighbor], cfpSubmission: [foreign] });
  const untouched = structuredClone(foreign);
  const result = await eraseDataSubject(state.db, { ...input, confirm: true });
  expect(result).toMatchObject({ registrationsUpdated: verified ? 2 : 1, cfpSubmissionsUpdated: verified ? 1 : 0, status: 'COMPLETED' });
  expect(neighbor.email).toBe(verified ? anonymizeEmail(email) : 'bob@example.com');
  if (verified) {
    expect(foreign.firstName).toBe('Redacted');
    expect(result.reason).toBeUndefined();
  } else {
    expect(foreign).toEqual(untouched);
    expect(result.reason).toBe('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED');
    expect(state.rows[0]).toMatchObject({ status: 'COMPLETED', notes: expect.stringContaining(`${result.reason}: This erasure observed an address-matched registration or CFP submission`) });
    expect(state.receipts.find(row => row.action === 'data_subject.erasure_verified')).toMatchObject({ diff: { status: 'COMPLETED', reason: result.reason } });
  }
});
it.each(['registration', 'cfpSubmission', 'alias'].flatMap(link => [email, 'verified@example.com'].map(retryAddress => ({ link, retryAddress }))))('retention instructions erase the linked account rows after provider verification: $link / $retryAddress', async ({ link, retryAddress }) => {
  let verified = false;
  vi.mocked(findUserIdsWithVerifiedEmail).mockImplementation(async address => verified && [email, retryAddress].includes(address) ? ['user_subject'] : []);
  vi.mocked(findVerifiedEmailsForUser).mockImplementation(async id => id === 'user_subject' && verified ? [...new Set([email, retryAddress])] : []);
  const base = { firstName: 'Ada', lastName: 'Lovelace', phone: null, emailVerifyTokenHash: null, phoneVerifyCodeHash: null, answers: [] };
  const linked = { ...base, id: 'linked', email: link === 'alias' ? anonymizeEmail(email) : email, clerkUserId: 'user_subject' };
  const registration = { ...base, id: 'retained_registration', email: 'registration@example.com', clerkUserId: 'user_subject' };
  const cfp = { ...base, id: 'retained_cfp', email: 'speaker@example.com', clerkUserId: 'user_subject' };
  const unrelated = { ...base, id: 'unrelated', email: 'unrelated@example.com', clerkUserId: 'user_other' };
  const state = catalogState({ registration: [registration, unrelated, ...(link !== 'cfpSubmission' ? [linked] : [])], cfpSubmission: [cfp, ...(link === 'cfpSubmission' ? [linked] : [])] });
  const untouched = structuredClone(unrelated);
  const retryInstruction = 'Submit the erasure as the operator for an accepted, verified mailbox of the linked account. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. If this screen rejects it, try another verified mailbox of the same account; if none is accepted, stop and escalate. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope.';
  const observedInstruction = `This erasure observed an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased. Account-keyed rows under other addresses, if any, were outside this erasure's scope. ${retryInstruction}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await eraseDataSubject(state.db, { ...input, subjectEmail: link === 'alias' ? anonymizeEmail(email) : email, confirm: true });
    expect(result.reason).toBe('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED');
    expect(erasureSuccessToast(result)).toBe(`Erasure completed. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: ${observedInstruction}`);
    expect(state.rows[attempt].notes).toBe(`UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: ${observedInstruction}`);
    expect(isFixedRequestNote(state.rows[attempt].notes as string)).toBe(true);
    expect(linked.email).toBe(anonymizeEmail(email));
    expect(registration).toMatchObject({ email: 'registration@example.com', firstName: 'Ada' });
    expect(cfp).toMatchObject({ email: 'speaker@example.com', firstName: 'Ada' });
  }
  // Follow the toast: provider verification first, then the operator resubmits.
  verified = true;
  const result = await eraseDataSubject(state.db, { ...input, subjectEmail: retryAddress, confirm: true });
  expect(result).toMatchObject({ status: 'COMPLETED', registrationsUpdated: 1, cfpSubmissionsUpdated: 1 });
  expect(result.reason).toBeUndefined();
  expect(registration).toMatchObject({ email: anonymizeEmail(retryAddress), firstName: 'Redacted', lastName: 'Redacted' });
  expect(cfp).toMatchObject({ email: anonymizeEmail(retryAddress), firstName: 'Redacted', lastName: 'Redacted' });
  expect(unrelated).toEqual(untouched);
  expect(state.rows[2]).toMatchObject({ status: 'COMPLETED', activeErasureKey: null, requestedByClerkId: input.requestedByClerkId });
  expect(erasureSuccessToast(result)).not.toContain('retained');
});
it('historical ledger housekeeping maps an unknown requester to the canonical unknown actor', async () => {
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date(), requestedByClerkId: email });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
});
it('stale retirement and its receipt roll back together', async () => {
  await admitStaleClaim();
  const before = structuredClone(state.rows);
  Object.assign(state.db, { auditLog: { findMany: async () => [], create: async () => { throw new Error('receipt unavailable'); } } });
  await expectRefusal(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' }), before, 'receipt unavailable');
});
it.each([false, true])('canonical ledger housekeeping is a write-free fixed point', async keyed => {
  state.rows.push({ id: 'old', subjectEmail: keyed ? subjectLedgerKey(email) : email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date(), notes: 'Erasure in progress', resultUrl: null, requestedByClerkId: null });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0].requestedByClerkId).toBe('unknown');
  const update = vi.spyOn(state.dataSubjectRequest, 'update');
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(update).not.toHaveBeenCalled();
});
it('an alias request keeps mailbox ownership exact even when its account can be resolved', async () => {
  const request = await createErasureRequest(state.db, { ...input, subjectEmail: anonymizeEmail(email) });
  expect(request.verifiedClerkIds).toEqual([]);
  expect(request.activeErasureKey).toMatch(/^dsa1\.[0-9a-f]{64}$/);
});
it('housekeeping never changes a processing row, including legacy notes and pointers', async () => {
  state.rows.push({ id: 'busy', subjectEmail: email, type: 'EXPORT', status: 'PROCESSING', updatedAt: new Date(), notes: email, resultUrl: email });
  const before = structuredClone(state.rows);
  await rewriteDiscoveredLedger(state.db, email, ['busy']);
  expect(state.rows).toEqual(before);
});
it('a keyed waiver failure survives export and subsequent stale retirement', async () => {
  const failed = { id: 'waiver', subjectEmail: subjectLedgerKey(email), type: 'ERASURE', status: 'FAILED', updatedAt: new Date(), notes: 'Volunteer waiver acceptance requires manual review before erasure', resultUrl: null };
  state.rows.push({ ...failed });
  await exportDataSubject(state.db, input);
  expect(state.rows[0]).toEqual(failed);
  await createErasureRequest(state.db, input);
  state.rows[2].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  await createErasureRequest(state.db, input);
  expect(state.rows[0]).toEqual(failed);
  expect(state.rows[2].status).toBe('FAILED');
});
it.each([email, 'keyed'])('scrubs free-text email notes for legacy and keyed subjects: %s', async value => {
  state.rows.push({ id: 'old', subjectEmail: value === 'keyed' ? subjectLedgerKey(email) : email, type: 'ERASURE', status: 'FAILED', updatedAt: new Date(), notes: `Contact ${email} for details` });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), notes: 'Historical request evidence retained; personal details removed.', resultUrl: null });
});
it('a loser of the stale retirement CAS surfaces the fixed active-erasure message', async () => {
  await admitStaleClaim();
  vi.spyOn(state.dataSubjectRequest, 'update').mockRejectedValueOnce({ code: 'P2025' });
  await expectRefusal(createErasureRequest(state.db, input), 1, 'An erasure request is already processing for this subject');
  expect(state.rows[0].status).toBe('PROCESSING');
});
it('an unexpected historical requester does not block export or stale retirement', async () => {
  state.rows.push({ id: 'old', subjectEmail: email, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: subjectLedgerKey(email), updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000), requestedByClerkId: email });
  await exportDataSubject(state.db, input);
  await createErasureRequest(state.db, input);
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
  expect(state.rows[2].status).toBe('PROCESSING');
});
it.each([false, true, 'different-account'])('an unsupported provider ID permits address erasure and retains every applicable reason: %s', async linked => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['provider_subject']);
  const request = await createErasureRequest(state.db, input);
  expect(request).toMatchObject({ activeErasureKey: subjectLedgerKey(email), verifiedClerkIds: [], accountClaimRefusalReason: 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' });
  expect(state.rows[0].notes).toBe('UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY');
  const base = { firstName: 'Ada', lastName: 'Lovelace', clerkUserId: linked === 'different-account' ? 'user_linked' : 'provider_subject', answers: [] };
  const addressRow = { ...base, id: 'address', email, clerkUserId: linked ? base.clerkUserId : null };
  const registration = { ...base, id: 'retained_registration', email: 'registration@example.com' };
  const cfp = { ...base, id: 'retained_cfp', email: 'speaker@example.com' };
  const other = catalogState({ registration: [addressRow, registration], cfpSubmission: [cfp] });
  const retained = structuredClone([registration, cfp]);
  const reason = linked ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' : 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY';
  const instruction = linked
    ? 'The identity provider returned an unsupported account identifier for the submitted address; erasing rows keyed to that identifier requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure. Check whether any retained rows belong to a different linked account with a supported identifier. If so, submit the erasure as the operator for an accepted, verified mailbox of that account. If no mailbox is verified, ask the subject to verify one first; if this screen accepts none of its verified mailboxes, stop and escalate.'
    : 'the identity provider returned an unsupported account identifier; account-wide erasure requires a supported account identifier or provider integration. Resubmitting a verified address with the same unsupported identifier still permits address-only erasure.';
  for (let attempt = 0; attempt < 2; attempt++) {
    // Ownership is provider-verified on both attempts; the unsupported ID is unchanged.
    const result = await eraseDataSubject(other.db, { ...input, confirm: true });
    expect(result).toMatchObject({ status: 'COMPLETED', reason, registrationsUpdated: attempt === 0 ? 1 : 0, cfpSubmissionsUpdated: 0 });
    expect(erasureSuccessToast(result)).toBe(`Erasure completed for this address only. ${reason}: ${instruction}`);
    expect(other.rows[attempt]).toMatchObject({ status: 'COMPLETED', notes: `${reason}: ${instruction}` });
    expect(isFixedRequestNote(other.rows[attempt].notes as string)).toBe(true);
    expect(other.receipts.filter(row => row.action === 'data_subject.erasure_verified')[attempt]).toMatchObject({ diff: { status: 'COMPLETED', reason } });
    expect(addressRow).toMatchObject({ email: anonymizeEmail(email), firstName: 'Redacted', lastName: 'Redacted' });
    expect([registration, cfp]).toEqual(retained);
  }
});
it.each(['data_subject.erasure', 'data_subject.export'])('legacy %s receipts retain failure evidence', async action => {
  const row = { id: 'audit_1', action, actorType: 'HUMAN', actorId: 'user_operator', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date() };
  for (const field of ['reason', 'detail', 'code', 'to']) {
    for (const value of field === 'to' ? ['FAILED'] : ['legacy failure text', null]) {
      const delta = canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectEmail: email, ...(field === 'to' ? { from: 'PROCESSING' } : {}), [field]: value } }, context);
      expect(delta).toMatchObject({ diff: { status: 'FAILED', reason: action === 'data_subject.erasure' ? 'ERASURE_FAILED' : 'EXPORT_FAILED' } });
      expect(JSON.stringify(delta)).not.toContain('legacy failure text');
    }
  }
  const clean = canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectEmail: email } }, context);
  expect(clean).toMatchObject({ diff: { status: 'COMPLETED' } });
  for (const type of ['ERASURE', 'EXPORT']) {
    const read = () => canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectEmail: email, type } }, context);
    if (type === (action === 'data_subject.erasure' ? 'ERASURE' : 'EXPORT')) expect(read()).toEqual(clean); else expect(read).toThrow();
  }
});
it('housekeeping CAS refuses a row that becomes processing without a new timestamp', async () => {
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date(), notes: email });
  const original = state.dataSubjectRequest.update;
  vi.spyOn(state.dataSubjectRequest, 'update').mockImplementationOnce(async args => {
    state.rows[0].status = 'PROCESSING';
    return original(args);
  });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: email, status: 'PROCESSING', notes: email });
});
it('export uses verified account attribution after layer 4 activation', async () => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]);
  const snapshot = exportDatabase({ registration: [{ ...exportRow('Registration'), email, clerkUserId: 'user_subject' },
    { ...exportRow('Registration', true), clerkUserId: 'user_subject' }] });
  const result = await exportDataSubject(snapshot.db, input);
  expect(result.bundle.registrations).toEqual([expect.objectContaining({ id: 'row-1', email })]);
  expect(result.json).not.toContain('bob@example.test');
});
it.each([false, true])('bounds admission serialization retries and scrubs exhausted conflicts: %s', async exhausted => {
  const insert = state.dataSubjectRequest.create;
  let attempts = 0;
  vi.spyOn(state.dataSubjectRequest, 'create').mockImplementation(async args => {
    const row = await insert(args);
    if (++attempts < 3 || exhausted) throw new Prisma.PrismaClientKnownRequestError('private Prisma admission details', { code: 'P2034', clientVersion: 'test' });
    return row;
  });
  const admission = createErasureRequest(state.db, input);
  if (exhausted) await expect(admission).rejects.toEqual(new Error('Erasure admission is busy. Please try again later.'));
  else await expect(admission).resolves.toMatchObject({ status: 'PROCESSING' });
  expect(attempts).toBe(3);
  expectLedger(exhausted ? 0 : 1);
});
it('retains a refreshed account claim after its initial mailbox moves without expanding product ownership', async () => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValueOnce([]);
  const first = await createErasureRequest(state.db, input);
  expect(first).toMatchObject({ activeErasureKey: accountErasureKey('user_subject'), verifiedClerkIds: [] });
  vi.mocked(findUserIdsWithVerifiedEmail).mockImplementation(async address => [address === email ? 'user_new' : 'user_subject']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(['other@example.com']);
  const before = structuredClone(state.rows);
  await expect(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })).rejects.toEqual(new Error('An erasure request is already processing for this subject'));
  expectLedger(before);
});
it.each([false, true])('accepts provider quoted mailboxes and includes them in conflict checks: %s', async conflict => {
  const quoted = '"ada contact"@example.com';
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([email, quoted]);
  if (conflict) state.rows.push({ id: 'quoted', type: 'ERASURE', status: 'PROCESSING', subjectEmail: subjectLedgerKey(quoted), activeErasureKey: subjectLedgerKey(quoted), updatedAt: new Date() });
  const admission = createErasureRequest(state.db, input);
  if (conflict) await expect(admission).rejects.toEqual(new Error('An erasure request is already processing for this subject'));
  else await expect(admission).resolves.toMatchObject({ activeErasureKey: accountErasureKey('user_subject') });
  expectLedger(1);
});
it('refuses completed watchdog evidence while preserving canonical and legacy failures', () => {
  const row = { id: 'audit_1', action: 'data_subject.watchdog_failed', actorType: 'SYSTEM', actorId: 'data-subject-erasure', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date() };
  const diff = processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'FAILED', reason: 'ERR_JOB_004' });
  expect(canonicalReceiptDelta('AuditLog', { ...row, diff }, context)).toEqual({});
  expect(canonicalReceiptDelta('AuditLog', { ...row, diff: { from: 'PROCESSING', to: 'FAILED' } }, context)).toEqual({ diff });
  for (const type of ['ERASURE', 'EXPORT']) expect(canonicalReceiptDelta('AuditLog', { ...row, diff: { type, from: 'PROCESSING', to: 'FAILED' } }, context)).toEqual({ diff });
  for (const reason of [undefined, 'ERASURE_FAILED', 'EXPORT_FAILED', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'])
    expect(() => canonicalReceiptDelta('AuditLog', { ...row, diff: { ...diff, reason } }, context)).toThrow();
  expect(() => canonicalReceiptDelta('AuditLog', { ...row, diff: processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'COMPLETED' }) }, context)).toThrow();
});
it.each(['erasure', 'export', 'watchdog_failed'])('canonical %s receipt reasons agree with action and status', action => {
  const row = { id: 'audit_1', action: `data_subject.${action}`, actorType: 'HUMAN', actorId: 'user_operator', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date() };
  const retained = ['UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED', 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY', 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'];
  for (const status of ['FAILED', 'COMPLETED']) for (const reason of [undefined, 'ERR_JOB_004', 'ERASURE_FAILED', 'EXPORT_FAILED', ...retained]) {
    const read = () => canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectKey: subjectLedgerKey(email), requestId: 'request_1', status, reason, counts: {} } }, context);
    const valid = status === 'FAILED' ? reason === ({ erasure: 'ERASURE_FAILED', export: 'EXPORT_FAILED', watchdog_failed: 'ERR_JOB_004' }[action])
      : action !== 'watchdog_failed' && (reason === undefined || action === 'erasure' && retained.includes(reason));
    if (valid) expect(read()).toEqual({}); else expect(read).toThrow();
  }
});
it('records address-only refusal discovered during ownership refresh', async () => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValueOnce([]).mockResolvedValue(['provider_subject']);
  const request = await createErasureRequest(state.db, input);
  expect(request).toMatchObject({ activeErasureKey: subjectLedgerKey(email), verifiedClerkIds: [], accountClaimRefusalReason: 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' });
  expect(state.rows[0].notes).toBe('UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY');
});
it.each(['AuditLog', 'DomainEvent'] as const)('binds verification evidence to the exact action in %s', model => {
 const field = model === 'AuditLog' ? 'diff' : 'payload';
 const row = { id: 'audit_1', actorType: 'HUMAN', actorId: 'user_operator', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date() };
 const receipt = processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'COMPLETED', pass: 1, verifiedAt: new Date(0).toISOString() });
 const read = (action: string, evidence: object) => canonicalReceiptDelta(model, { ...row, action, name: action, [field]: evidence }, context);
 expect(read('data_subject.erasure_verified', receipt)).toEqual({});
 for (const action of ['data_subject.erasure', 'data_subject.export', 'data_subject.watchdog_failed']) expect(() => read(action, receipt)).toThrow(new Error('Unverifiable process evidence'));
 for (const evidence of [processReceipt({ subjectEmail: email, requestId: 'request_1', status: 'COMPLETED' }), { ...receipt, verifiedAt: undefined }, { ...receipt, pass: undefined }, { ...receipt, status: 'FAILED' }])
  expect(() => read('data_subject.erasure_verified', evidence)).toThrow(new Error('Unverifiable process evidence'));
});
