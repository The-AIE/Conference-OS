/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(), findVerifiedEmailsForUser: vi.fn() }));
import { findUserIdsWithVerifiedEmail, findVerifiedEmailsForUser } from '@/lib/identity/provider';
import { createErasureRequest, DSAR_STALE_PROCESSING_MS } from '@/lib/data-subject-rights/requests';
import { rewriteDiscoveredLedger, subjectLedgerKey } from '@/lib/data-subject-rights/alias';
import { erasureSuccessToast } from '@/app/(admin)/organizer/compliance/data-requests/erasure-toast';
import type { DataSubjectTransactionalDb } from '@/lib/data-subject-rights/subject';
const email = 'ada@example.com';
const input = { subjectEmail: email, requestedByClerkId: 'user_operator' };
type Row = Record<string, unknown> & { id: string; subjectEmail: string; status: string; type: string; updatedAt: Date };
function ledger() {
  const rows: Row[] = [];
  const receipts: object[] = [];
  let transactions = Promise.resolve();
  let inTransaction = false;
  let beforeTransaction = () => {};
  const matches = (row: Row, where: Record<string, unknown>): boolean => Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return (value as Record<string, unknown>[]).every(item => matches(row, item));
    if (key === 'OR') return (value as Record<string, unknown>[]).some(item => matches(row, item));
    if (value instanceof Date) return row[key] instanceof Date && (row[key] as Date).getTime() === value.getTime();
    if (value && typeof value === 'object') {
      const filter = value as { in?: string[]; equals?: string };
      return filter.in ? filter.in.includes(String(row[key])) : String(row[key]).toLowerCase() === filter.equals?.toLowerCase();
    }
    return row[key] === value;
  });
  const dataSubjectRequest = {
    findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter(row => matches(row, where)).map(row => ({ ...row })),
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
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
      const selected = rows.filter(row => matches(row, where));
      selected.forEach(row => Object.assign(row, { updatedAt: new Date() }, data)); return { count: selected.length };
    },
  };
  const db = { dataSubjectRequest, auditLog: { create: async ({ data }: { data: object }) => { receipts.push(data); } },
    $transaction: (fn: (tx: unknown) => unknown) => {
      const result = transactions.then(async () => {
        beforeTransaction();
        const snapshot = structuredClone(rows);
        const receiptCount = receipts.length;
        inTransaction = true;
        try { return await fn(db); } catch (error) { rows.splice(0, rows.length, ...snapshot); receipts.splice(receiptCount); throw error; }
        finally { inTransaction = false; }
      });
      transactions = result.then(() => {}, () => {});
      return result;
    } };
  return { db: db as unknown as DataSubjectTransactionalDb, dataSubjectRequest, rows, receipts, inTransaction: () => inTransaction, before: (fn: () => void) => { beforeTransaction = fn; } };
}
type ProductRow = { id: string; email: string; clerkUserId: string | null; firstName: string; lastName: string };
type Where = { OR?: Where[]; email?: { equals: string }; clerkUserId?: { in: string[] }; id?: { in?: string[]; notIn?: string[] } };
const matches = (row: ProductRow, where: Where): boolean =>
  (!where.OR || where.OR.some(clause => matches(row, clause))) &&
  (!where.email || row.email.toLowerCase() === where.email.equals.toLowerCase()) &&
  (!where.clerkUserId || row.clerkUserId !== null && where.clerkUserId.in.includes(row.clerkUserId)) &&
  (!where.id?.in || where.id.in.includes(row.id)) &&
  (!where.id?.notIn || !where.id.notIn.includes(row.id));
const table = (rows: ProductRow[]) => ({
  findMany: async ({ where }: { where: Where }) => rows.filter(row => matches(row, where)).map(row => structuredClone(row)),
  updateMany: async ({ where, data }: { where: Where; data: object }) => {
    const selected = rows.filter(row => matches(row, where));
    selected.forEach(row => Object.assign(row, data));
    return { count: selected.length };
  },
});
beforeEach(async () => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([email, 'other@example.com', (await import('@/lib/data-subject-rights/alias')).anonymizeEmail(email)]);
});
afterEach(() => vi.unstubAllEnvs());
it('two verified addresses contend on one account claim', async () => {
  const state = ledger();
  const results = await Promise.allSettled([createErasureRequest(state.db, input), createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(state.rows).toHaveLength(1);
  expect(state.rows[0].activeErasureKey).not.toBe(state.rows[0].subjectEmail);
  expect(JSON.stringify(state.rows)).not.toContain('user_subject');
});
it.each([{ owners: [] }, { owners: ['user_one', 'user_two'] }])('handles authoritative empty or ambiguous ownership: $owners', async ({ owners }) => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(owners);
  const state = ledger();
  if (owners.length === 0) {
    await createErasureRequest(state.db, input);
    expect(state.rows[0].activeErasureKey).toBe(subjectLedgerKey(email));
  } else {
    await expect(createErasureRequest(state.db, input)).rejects.toThrow();
    expect(state.rows).toEqual([]);
  }
});
it.each(['PROCESSING', 'COMPLETED', 'UNRELATED', 'LEGACY', 'LEGACY_KEYED', 'LEGACY_RELEASED', 'LEGACY_UNRELATED'])('checks an earlier address claim after provider verification changes: %s', async status => {
  const state = ledger();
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
    await expect(second).rejects.toThrow('An erasure request is already processing for this subject');
    expect(state.rows).toEqual(before);
    expect(state.receipts).toEqual([]);
  } else {
    await second;
    expect(state.rows).toHaveLength(2);
    expect(state.rows[1].activeErasureKey).toMatch(/^dsa1\./);
  }
});
it.each([null, [], ['other@example.com'], ['not-an-email']])('refuses unverifiable account mailboxes before admission: %s', async addresses => {
  const state = ledger();
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue(addresses as string[]);
  await expect(createErasureRequest(state.db, input)).rejects.toThrow('Invalid verified subject ownership');
  expect(state.rows).toEqual([]);
  expect(state.receipts).toEqual([]);
});
it('blocks another mailbox after the processing subject moves to a different verified account', async () => {
  const state = ledger();
  await createErasureRequest(state.db, input);
  const before = structuredClone(state.rows);
  expect(before[0]).toMatchObject({ status: 'PROCESSING', subjectEmail: subjectLedgerKey(email) });
  expect(before[0].activeErasureKey).toMatch(/^dsa1\./);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_new_account']);
  vi.mocked(findVerifiedEmailsForUser).mockResolvedValue([email, 'other@example.com']);
  await expect(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })).rejects.toThrow('An erasure request is already processing for this subject');
  expect(state.rows).toEqual(before);
  expect(state.receipts).toEqual([]);
  Object.assign(state.rows[0], { status: 'COMPLETED', activeErasureKey: null });
  await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
  expect(state.rows).toHaveLength(2);
  expect(state.rows[1].activeErasureKey).not.toBe(before[0].activeErasureKey);
});
it('checks the pre-verification address claim in the admission transaction', async () => {
  const state = ledger();
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue([]);
  await createErasureRequest(state.db, input);
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['user_subject']);
  const checks: boolean[] = [];
  const read = state.dataSubjectRequest.findMany;
  vi.spyOn(state.dataSubjectRequest, 'findMany').mockImplementation(args => {
    if (args.where.status === 'PROCESSING') checks.push(state.inTransaction());
    return read(args);
  });
  await expect(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })).rejects.toThrow('An erasure request is already processing for this subject');
  expect(checks.length).toBeGreaterThan(0);
  expect(checks.every(Boolean)).toBe(true);
  expect(state.rows).toHaveLength(1);
});
it.each([false, true])('rechecks an account admitted before a delayed address admission: completed=%s', async completed => {
  const state = ledger();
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
    expect(state.rows[1].activeErasureKey).toBe(subjectLedgerKey(email));
  } else {
    await expect(delayed).rejects.toThrow('An erasure request is already processing for this subject');
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].activeErasureKey).toMatch(/^dsa1\./);
  }
  expect(state.receipts).toEqual([]);
});
it('missing key, provider failure and invalid actor write nothing', async () => {
  const state = ledger();
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  await expect(createErasureRequest(state.db, input)).rejects.toThrow();
  expect(state.rows).toEqual([]);
  vi.unstubAllEnvs();
  vi.mocked(findUserIdsWithVerifiedEmail).mockRejectedValueOnce(new Error('provider unavailable'));
  await expect(createErasureRequest(state.db, input)).rejects.toThrow();
  await expect(createErasureRequest(state.db, { ...input, requestedByClerkId: email })).rejects.toThrow();
  expect(state.rows).toEqual([]);
});
it.each([null, '', 'unknown'])('rejects an unavailable actor before new erasure admission: %s', async requestedByClerkId => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: null,
    updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) });
  const before = structuredClone(state.rows);
  await expect(createErasureRequest(state.db, { ...input, requestedByClerkId })).rejects.toThrow('Invalid process operator identifier');
  expect(state.rows).toEqual(before);
  expect(state.receipts).toEqual([]);
});
it.each([null, '', 'unknown'])('preserves historical unknown-actor fallback during ledger rewrite: %s', async requestedByClerkId => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'ERASURE', status: 'COMPLETED', updatedAt: new Date(), requestedByClerkId });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
  await createErasureRequest(state.db, input);
  expect(state.rows[1]).toMatchObject({ requestedByClerkId: 'user_operator', status: 'PROCESSING' });
});
it('retires a stale account claim under another address and preserves its ledger key', async () => {
  const state = ledger();
  await createErasureRequest(state.db, input);
  const oldKey = state.rows[0].subjectEmail;
  state.rows[0].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  await createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' });
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', activeErasureKey: null, subjectEmail: oldKey });
  expect(state.rows[1].activeErasureKey).not.toBeNull();
  expect(state.receipts).toHaveLength(1);
  for (const identifier of [email, 'other@example.com', 'Ada Lovelace', '+15551234567']) {
    expect(JSON.stringify([...state.rows, ...state.receipts])).not.toContain(identifier);
  }
});
it('refuses takeover when progress advances after stale discovery', async () => {
  const state = ledger();
  await createErasureRequest(state.db, input);
  state.rows[0].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  state.before(() => { state.rows[0].updatedAt = new Date(); });
  await expect(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })).rejects.toThrow(/processing/);
  expect(state.rows).toHaveLength(1);
  expect(state.rows[0].status).toBe('PROCESSING');
  expect(state.receipts).toEqual([]);
});
it('housekeeping removes legacy notes and export pointers without renewing progress', async () => {
  const state = ledger();
  const stamp = new Date('2026-01-01T00:00:00Z');
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: stamp, notes: 'Ada Lovelace +15551234567', resultUrl: 'https://example.com/ada@example.com' });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), updatedAt: stamp, resultUrl: null });
  expect(JSON.stringify(state.rows)).not.toContain('Ada Lovelace');
  expect(JSON.stringify(state.rows)).not.toContain('+15551234567');
});
it('canonicalizes attributable historical evidence and refuses foreign or unknown shapes', async () => {
  const { canonicalReceiptDelta } = await import('@/lib/data-subject-rights/receipts');
  const context = { subjectEmail: email, requestIds: ['request_1'] };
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
  const state = ledger();
  const retiredAt = new Date('2026-02-02T00:00:00Z');
  state.before(() => { if (state.rows[0]) Object.assign(state.rows[0], { status: 'FAILED', activeErasureKey: null, updatedAt: retiredAt, notes: 'retirement evidence' }); });
  const { eraseDataSubject } = await import('@/lib/data-subject-rights');
  await expect(eraseDataSubject(state.db, { ...input, confirm: true })).rejects.toThrow(/claim/);
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', activeErasureKey: null, updatedAt: retiredAt, notes: 'retirement evidence' });
  expect(state.receipts).toEqual([]);
});
it('canonical DomainEvent evidence preserves dispatch state and refuses invalid timestamps', async () => {
  const { canonicalReceiptDelta } = await import('@/lib/data-subject-rights/receipts');
  const row = { id: 'event_1', name: 'data_subject.export', actorType: 'HUMAN', actorId: 'user_operator', createdAt: new Date(), dispatchedAt: new Date(), payload: { requestId: 'request_1', subjectEmail: email, name: 'Ada Lovelace', phone: '+15551234567', registrationCount: 1 } };
  const context = { subjectEmail: email, requestIds: ['request_1'] };
  const delta = canonicalReceiptDelta('DomainEvent', row, context);
  expect(Object.keys(delta)).toEqual(['payload']);
  expect(JSON.stringify(delta)).not.toContain('Ada Lovelace');
  expect(canonicalReceiptDelta('DomainEvent', { ...row, ...delta }, context)).toEqual({});
  expect(() => canonicalReceiptDelta('DomainEvent', { ...row, createdAt: new Date(NaN) }, context)).toThrow();
});
it('missing key blocks both public operations without touching bookkeeping', async () => {
  const state = ledger();
  const { eraseDataSubject, exportDataSubject } = await import('@/lib/data-subject-rights');
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '');
  await expect(eraseDataSubject(state.db, { ...input, confirm: true })).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
  await expect(exportDataSubject(state.db, input)).rejects.toThrow(/DATA_SUBJECT_ERASURE_KEY/);
  expect(state.rows).toEqual([]);
  expect(state.receipts).toEqual([]);
});
it('refuses malformed historical claim evidence before admitting another request', async () => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'UNKNOWN', status: 'PROCESSING', updatedAt: new Date(NaN) });
  await expect(createErasureRequest(state.db, input)).rejects.toThrow(/historical/);
  expect(state.rows).toHaveLength(1);
  expect(state.receipts).toEqual([]);
});
function emptyProductTables() {
  return Object.fromEntries(['registration', 'registrationAnswer', 'scholarshipApplication', 'virtualRegistration', 'ticketOrder', 'groupSeat', 'cfpSubmission', 'speakerComm', 'volunteerProfile', 'volunteerBenefitGrant', 'volunteerWaiverAcceptance']
    .map(key => [key, { findMany: async () => [], updateMany: async () => ({ count: 0 }) }]));
}
it('export receipt failure rolls completion back and stores only a fixed failure reason', async () => {
  const state = ledger();
  Object.assign(state.db, emptyProductTables(), { auditLog: { create: async () => { throw new Error('Ada Lovelace +15551234567'); } } });
  const { exportDataSubject } = await import('@/lib/data-subject-rights');
  await expect(exportDataSubject(state.db, input)).rejects.toThrow('Ada Lovelace');
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', notes: 'EXPORT_FAILED' });
  expect(JSON.stringify(state.rows)).not.toContain('Ada Lovelace');
  expect(state.receipts).toEqual([]);
});
it('export completion and catch preserve a concurrently retired request', async () => {
  const state = ledger();
  Object.assign(state.db, emptyProductTables());
  state.before(() => { if (state.rows[0]) Object.assign(state.rows[0], { status: 'FAILED', notes: 'retired', activeErasureKey: null }); });
  const { exportDataSubject } = await import('@/lib/data-subject-rights');
  await expect(exportDataSubject(state.db, input)).rejects.toMatchObject({ code: 'P2025' });
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', notes: 'retired' });
  expect(state.receipts).toEqual([]);
});
it.each([false, true])('registration-linked account is erased only with verified ownership: %s', async verified => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(verified ? ['user_foreign'] : []);
  const state = ledger();
  const registration = { id: 'reg_1', email, clerkUserId: 'user_foreign', firstName: 'Ada', lastName: 'Lovelace', phone: null, emailVerifyTokenHash: null, phoneVerifyCodeHash: null, answers: [] };
  const neighbor = { ...registration, id: 'reg_neighbor', email: 'bob@example.com' };
  const foreign = { id: 'cfp_1', email: 'bob@example.com', clerkUserId: 'user_foreign', firstName: 'Bob', lastName: 'Neighbor' };
  Object.assign(state.db, emptyProductTables(), {
    registration: table([registration, neighbor]), cfpSubmission: table([foreign]),
  });
  const { eraseDataSubject } = await import('@/lib/data-subject-rights');
  const result = await eraseDataSubject(state.db, { ...input, confirm: true });
  expect(result.registrationsUpdated).toBe(verified ? 2 : 1);
  expect(neighbor.email).toBe(verified ? (await import('@/lib/data-subject-rights/alias')).anonymizeEmail('bob@example.com') : 'bob@example.com');
  expect(result.cfpSubmissionsUpdated).toBe(verified ? 1 : 0);
  expect(result.status).toBe('COMPLETED');
  if (verified) {
    expect(foreign.firstName).toBe('Redacted');
    expect(result.reason).toBeUndefined();
  } else {
    expect(foreign).toEqual({ id: 'cfp_1', email: 'bob@example.com', clerkUserId: 'user_foreign', firstName: 'Bob', lastName: 'Neighbor' });
    expect(result.reason).toBe('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED');
    expect(state.rows[0]).toMatchObject({ status: 'COMPLETED', notes: expect.stringContaining(`${result.reason}: Ask the subject to verify that address`) });
    expect(state.receipts[0]).toMatchObject({ diff: { status: 'COMPLETED', reason: result.reason } });
  }
});
it.each(['registration', 'cfpSubmission'].flatMap(link => [email, 'verified@example.com'].map(retryAddress => ({ link, retryAddress }))))('retention instructions erase the linked account rows after provider verification: $link / $retryAddress', async ({ link, retryAddress }) => {
  const state = ledger();
  let verified = false;
  vi.mocked(findUserIdsWithVerifiedEmail).mockImplementation(async address => verified && [email, retryAddress].includes(address) ? ['user_subject'] : []);
  vi.mocked(findVerifiedEmailsForUser).mockImplementation(async id => id === 'user_subject' && verified ? [...new Set([email, retryAddress])] : []);
  const base = { firstName: 'Ada', lastName: 'Lovelace', phone: null, emailVerifyTokenHash: null, phoneVerifyCodeHash: null, answers: [] };
  const linked = { ...base, id: 'linked', email, clerkUserId: 'user_subject' };
  const registration = { ...base, id: 'retained_registration', email: 'registration@example.com', clerkUserId: 'user_subject' };
  const cfp = { ...base, id: 'retained_cfp', email: 'speaker@example.com', clerkUserId: 'user_subject' };
  const unrelated = { ...base, id: 'unrelated', email: 'unrelated@example.com', clerkUserId: 'user_other' };
  const untouched = structuredClone(unrelated);
  Object.assign(state.db, emptyProductTables(), {
    registration: table([registration, unrelated, ...(link === 'registration' ? [linked] : [])]),
    cfpSubmission: table([cfp, ...(link === 'cfpSubmission' ? [linked] : [])]),
  });
  const { eraseDataSubject } = await import('@/lib/data-subject-rights');
  const { anonymizeEmail, isFixedRequestNote } = await import('@/lib/data-subject-rights/alias');
  const instruction = 'Ask the subject to verify that address on the account that owns the retained rows in the identity provider, then submit the erasure as the operator for a verified address of that account. Retrying the same unverified address returns UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED and retains those rows.';
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await eraseDataSubject(state.db, { ...input, confirm: true });
    expect(result.reason).toBe('UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED');
    expect(erasureSuccessToast(result)).toBe(`Erasure completed. UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: linked account rows were retained. ${instruction}`);
    expect(state.rows[attempt].notes).toBe(`UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED: ${instruction}`);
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
  expect(registration).toMatchObject({ email: anonymizeEmail('registration@example.com'), firstName: 'Redacted', lastName: 'Redacted' });
  expect(cfp).toMatchObject({ email: anonymizeEmail('speaker@example.com'), firstName: 'Redacted', lastName: 'Redacted' });
  expect(unrelated).toEqual(untouched);
  expect(state.rows[2]).toMatchObject({ status: 'COMPLETED', activeErasureKey: null, requestedByClerkId: input.requestedByClerkId });
  expect(erasureSuccessToast(result)).not.toContain('retained');
});
it('historical ledger housekeeping maps an unknown requester to the canonical unknown actor', async () => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date(), requestedByClerkId: email });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
});
it('stale retirement and its receipt roll back together', async () => {
  const state = ledger();
  await createErasureRequest(state.db, input);
  state.rows[0].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  const before = structuredClone(state.rows);
  Object.assign(state.db, { auditLog: { create: async () => { throw new Error('receipt unavailable'); } } });
  await expect(createErasureRequest(state.db, { ...input, subjectEmail: 'other@example.com' })).rejects.toThrow('receipt unavailable');
  expect(state.rows).toEqual(before);
  expect(state.receipts).toEqual([]);
});
it('canonical ledger housekeeping is a write-free fixed point', async () => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date() });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  const update = vi.spyOn(state.dataSubjectRequest, 'update');
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(update).not.toHaveBeenCalled();
});
it('an alias request keeps mailbox ownership exact even when its account can be resolved', async () => {
  const state = ledger();
  const { anonymizeEmail } = await import('@/lib/data-subject-rights/alias');
  const request = await createErasureRequest(state.db, { ...input, subjectEmail: anonymizeEmail(email) });
  expect(request.verifiedClerkIds).toEqual([]);
  expect(request.activeErasureKey).toMatch(/^dsa1\.[0-9a-f]{64}$/);
});
it('housekeeping never changes a processing row, including legacy notes and pointers', async () => {
  const state = ledger();
  state.rows.push({ id: 'busy', subjectEmail: email, type: 'EXPORT', status: 'PROCESSING', updatedAt: new Date(), notes: email, resultUrl: email });
  const before = structuredClone(state.rows);
  await rewriteDiscoveredLedger(state.db, email, ['busy']);
  expect(state.rows).toEqual(before);
});
it('a keyed waiver failure survives export and subsequent stale retirement', async () => {
  const state = ledger();
  Object.assign(state.db, emptyProductTables());
  const failed = { id: 'waiver', subjectEmail: subjectLedgerKey(email), type: 'ERASURE', status: 'FAILED', updatedAt: new Date(), notes: 'Volunteer waiver acceptance requires manual review before erasure', resultUrl: null };
  state.rows.push({ ...failed });
  const { exportDataSubject } = await import('@/lib/data-subject-rights');
  await exportDataSubject(state.db, input);
  expect(state.rows[0]).toEqual(failed);
  await createErasureRequest(state.db, input);
  state.rows[2].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  await createErasureRequest(state.db, input);
  expect(state.rows[0]).toEqual(failed);
  expect(state.rows[2].status).toBe('FAILED');
});
it.each([email, 'keyed'])('scrubs free-text email notes for legacy and keyed subjects: %s', async value => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: value === 'keyed' ? subjectLedgerKey(email) : email, type: 'ERASURE', status: 'FAILED', updatedAt: new Date(), notes: `Contact ${email} for details` });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(email), notes: 'Historical request evidence retained; personal details removed.', resultUrl: null });
});
it('a loser of the stale retirement CAS surfaces the fixed active-erasure message', async () => {
  const state = ledger();
  await createErasureRequest(state.db, input);
  state.rows[0].updatedAt = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
  vi.spyOn(state.dataSubjectRequest, 'update').mockRejectedValueOnce({ code: 'P2025' });
  await expect(createErasureRequest(state.db, input)).rejects.toThrow('An erasure request is already processing for this subject');
  expect(state.rows).toHaveLength(1);
  expect(state.rows[0].status).toBe('PROCESSING');
  expect(state.receipts).toEqual([]);
});
it('an unexpected historical requester does not block export or stale retirement', async () => {
  const state = ledger();
  Object.assign(state.db, emptyProductTables());
  state.rows.push({ id: 'old', subjectEmail: email, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: subjectLedgerKey(email), updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000), requestedByClerkId: email });
  const { exportDataSubject } = await import('@/lib/data-subject-rights');
  await exportDataSubject(state.db, input);
  await createErasureRequest(state.db, input);
  expect(state.rows[0]).toMatchObject({ status: 'FAILED', requestedByClerkId: 'unknown', subjectEmail: subjectLedgerKey(email) });
  expect(state.rows[2].status).toBe('PROCESSING');
});
it.each([false, true])('an unsupported provider ID permits address erasure and retains every applicable reason: %s', async linked => {
  vi.mocked(findUserIdsWithVerifiedEmail).mockResolvedValue(['provider_subject']);
  const state = ledger();
  const request = await createErasureRequest(state.db, input);
  expect(request).toMatchObject({ activeErasureKey: subjectLedgerKey(email), verifiedClerkIds: [], accountClaimRefusalReason: 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' });
  expect(state.rows[0].notes).toBe('UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY');
  const other = ledger();
  const base = { firstName: 'Ada', lastName: 'Lovelace', clerkUserId: 'provider_subject', answers: [] };
  const addressRow = { ...base, id: 'address', email, clerkUserId: linked ? 'provider_subject' : null };
  const registration = { ...base, id: 'retained_registration', email: 'registration@example.com' };
  const cfp = { ...base, id: 'retained_cfp', email: 'speaker@example.com' };
  const retained = structuredClone([registration, cfp]);
  Object.assign(other.db, emptyProductTables(), { registration: table([addressRow, registration]), cfpSubmission: table([cfp]) });
  const { eraseDataSubject } = await import('@/lib/data-subject-rights');
  const { anonymizeEmail, isFixedRequestNote } = await import('@/lib/data-subject-rights/alias');
  const reason = linked ? 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' : 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY';
  const instruction = linked
    ? 'Account-keyed rows cannot be erased through this screen while the account identifier is unsupported. Resubmitting a verified address still retains those rows. Verify the account with the operator; account-wide erasure requires a supported account identifier or provider integration.'
    : 'the identity provider returned an unsupported account identifier; verify the account with the operator before retrying.';
  for (let attempt = 0; attempt < 2; attempt++) {
    // Ownership is provider-verified on both attempts; the unsupported ID is unchanged.
    const result = await eraseDataSubject(other.db, { ...input, confirm: true });
    expect(result).toMatchObject({ status: 'COMPLETED', reason, registrationsUpdated: attempt === 0 ? 1 : 0, cfpSubmissionsUpdated: 0 });
    expect(erasureSuccessToast(result)).toBe(`Erasure completed for this address only. ${reason}: ${instruction}`);
    expect(other.rows[attempt]).toMatchObject({ status: 'COMPLETED', notes: `${reason}: ${instruction}` });
    expect(isFixedRequestNote(other.rows[attempt].notes as string)).toBe(true);
    expect(other.receipts[attempt]).toMatchObject({ diff: { status: 'COMPLETED', reason } });
    expect(addressRow).toMatchObject({ email: anonymizeEmail(email), firstName: 'Redacted', lastName: 'Redacted' });
    expect([registration, cfp]).toEqual(retained);
  }
});
it.each(['data_subject.erasure', 'data_subject.export'])('legacy %s receipts retain failure evidence', async action => {
  const { canonicalReceiptDelta } = await import('@/lib/data-subject-rights/receipts');
  const row = { id: 'audit_1', action, actorType: 'HUMAN', actorId: 'user_operator', entityType: 'DataSubjectRequest', entityId: 'request_1', createdAt: new Date() };
  const context = { subjectEmail: email, requestIds: ['request_1'] };
  for (const field of ['reason', 'detail', 'code']) {
    for (const value of ['legacy failure text', null]) {
      const delta = canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectEmail: email, [field]: value } }, context);
      expect(delta).toMatchObject({ diff: { status: 'FAILED', reason: action === 'data_subject.erasure' ? 'ERASURE_FAILED' : 'EXPORT_FAILED' } });
      expect(JSON.stringify(delta)).not.toContain('legacy failure text');
    }
  }
  const clean = canonicalReceiptDelta('AuditLog', { ...row, diff: { subjectEmail: email } }, context);
  expect(clean).toMatchObject({ diff: { status: 'COMPLETED' } });
});
it('housekeeping CAS refuses a row that becomes processing without a new timestamp', async () => {
  const state = ledger();
  state.rows.push({ id: 'old', subjectEmail: email, type: 'EXPORT', status: 'COMPLETED', updatedAt: new Date(), notes: email });
  const original = state.dataSubjectRequest.update;
  vi.spyOn(state.dataSubjectRequest, 'update').mockImplementationOnce(async args => {
    state.rows[0].status = 'PROCESSING';
    return original(args);
  });
  await rewriteDiscoveredLedger(state.db, email, ['old']);
  expect(state.rows[0]).toMatchObject({ subjectEmail: email, status: 'PROCESSING', notes: email });
});

it('export retains its legacy registration-linked attribution until layer 4 PR 2', async () => {
  const state = ledger();
  const registration = { id: 'reg_1', email, clerkUserId: 'user_subject', firstName: 'Ada', lastName: 'Lovelace', createdAt: new Date('2026-01-01'), answers: [] };
  const neighbor = { ...registration, id: 'reg_2', email: 'other@example.com' };
  Object.assign(state.db, emptyProductTables(), { registration: {
    findMany: async ({ where }: { where: { clerkUserId?: unknown } }) => where.clerkUserId ? [neighbor] : [registration],
  } });
  const { exportDataSubject } = await import('@/lib/data-subject-rights');
  const result = await exportDataSubject(state.db, input);
  expect(result.bundle.registrations).toEqual([expect.objectContaining({ id: 'reg_1' }), expect.objectContaining({ id: 'reg_2' })]);
});

it.each([false, true])('bounds admission serialization retries and scrubs exhausted conflicts: %s', async exhausted => {
  const state = ledger();
  const insert = state.dataSubjectRequest.create;
  let attempts = 0;
  vi.spyOn(state.dataSubjectRequest, 'create').mockImplementation(async args => {
    const row = await insert(args);
    if (++attempts < 3 || exhausted) throw new Prisma.PrismaClientKnownRequestError('private Prisma admission details', { code: 'P2034', clientVersion: 'test' });
    return row;
  });
  const admission = createErasureRequest(state.db, input);
  if (exhausted) await expect(admission).rejects.toThrow('An erasure request is already processing for this subject');
  else await expect(admission).resolves.toMatchObject({ status: 'PROCESSING' });
  expect(attempts).toBe(3);
  expect(state.rows).toHaveLength(exhausted ? 0 : 1);
  expect(state.receipts).toEqual([]);
});
