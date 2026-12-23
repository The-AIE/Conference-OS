/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: vi.fn(async () => []) }));
import { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { KNOWN_LIMITS } from '@/lib/data-subject-rights/inventory';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anonymizeEmail, claimSubjectLedger, erasureKeyBytes, freshErasedCapability,
  isAnonymizedEmail, isErasedCapability, legacyAnonymizeEmail, normalizeSubjectEmail,
  subjectEmailLookupValues, subjectLedgerKey, volunteerErasedAlias, parseErasedAlias,
} from '@/lib/data-subject-rights/alias';
import { PHONE_COLUMNS, findIdsByPhone, phoneDigits, phoneDigitVariants, phoneValueMatches, subjectPhoneDigits } from '@/lib/data-subject-rights/phone-lookup';
import { redactString, rewriteReceiptEmails, valueMentionsSubject } from '@/lib/data-subject-rights/redact';
import { redactString as mainRedact, valueMentionsSubject as mainMentions } from '../fixtures/data-subject-rights/main-redact';
import { createErasureRequest, DSAR_STALE_PROCESSING_MS } from '@/lib/data-subject-rights/requests';
import { flagStaleProcessingDataSubjectRequests, type DsarWatchdogDb } from '@/inngest/data-subject-request-watchdog';
import type { DataSubjectTransactionalDb } from '@/lib/data-subject-rights/subject';

const EMAIL = 'ada@example.com';
const PHONE = '+15551234567';
it('emits only fixed-point phone variants across generated national prefixes', () => {
  const failures: string[] = [];
  for (let prefix = 0; prefix < 1000; prefix++) {
    const national = `${String(prefix).padStart(3, '0')}5551234`;
    for (const value of [national, `+1${national}`, `%2B1${national}`, `001${national}`]) {
      for (const variant of phoneDigitVariants(value)) {
        if (variant.length < 7 || phoneDigits(variant) !== variant) failures.push(`${value}: ${variant}`);
      }
    }
  }
  expect(failures).toEqual([]);
  expect(phoneDigitVariants('+10055512345')).toEqual(['10055512345']);
  expect(phoneDigitVariants('+15551234567')).toEqual(['15551234567', '5551234567']);
});
const bag = { subjectEmail: EMAIL, emails: [EMAIL], phones: new Set([PHONE]), clerk: new Set(['user_ada']), ids: ['reg_ada'] };

afterEach(() => vi.unstubAllEnvs());

describe('unwired data-subject foundations', () => {
  it('normalizes identifiers and separates keyed aliases, ledger keys, and profile aliases', () => {
    const key = 'a'.repeat(64);
    vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', key);
    const digest = (purpose: string, value: string) => createHmac('sha256', Buffer.from(key, 'hex'))
      .update(`${purpose}\0${value}`).digest('hex');
    expect(normalizeSubjectEmail(' ADA@EXAMPLE.COM ')).toBe(EMAIL);
    expect(anonymizeEmail(' ADA@EXAMPLE.COM ')).toBe(`erased+${digest('alias', EMAIL).slice(0, 32)}@erased.invalid`);
    expect(subjectLedgerKey(EMAIL)).toBe(`dsr1.${digest('ledger', EMAIL)}`);
    expect(subjectLedgerKey(subjectLedgerKey(EMAIL))).toBe(subjectLedgerKey(EMAIL));
    expect(volunteerErasedAlias(EMAIL, 'profile-1')).not.toBe(volunteerErasedAlias(EMAIL, 'profile-2'));
    expect(subjectEmailLookupValues(EMAIL)).toEqual([EMAIL, anonymizeEmail(EMAIL), legacyAnonymizeEmail(EMAIL)]);
    for (const alias of [anonymizeEmail(EMAIL), legacyAnonymizeEmail(EMAIL), volunteerErasedAlias(EMAIL, 'profile-1')]) {
      expect(isAnonymizedEmail(alias)).toBe(true);
      expect(subjectEmailLookupValues(alias)).toEqual([alias]);
    }
    expect(phoneDigits('+1 (555) 123-4567')).toBe('15551234567');
    expect(phoneValueMatches('+1 (555) 123-4567', [PHONE])).toBe(true);
    expect(subjectPhoneDigits('1234')).toBeNull();
    expect(subjectPhoneDigits('-----')).toBeNull();
  });

  it.each([' ', '\t', '\n', '\r', '\f', '\v'])('recognizes ASCII whitespace %j before encoded plus', (prefix) => {
    expect(phoneDigits(`${prefix}%2B442033334444`)).toBe('442033334444');
    expect(phoneValueMatches(`${prefix}%2b442033334444`, ['+442033334444'])).toBe(true);
  });

  it.each(['\u00a0', '\ufeff', '\u2003'])('preserves the encoded digit after non-ASCII whitespace %j', (prefix) => {
    expect(phoneDigits(`${prefix}%2B442033334444`)).toBe('2442033334444');
    expect(phoneValueMatches(`${prefix}%2b442033334444`, ['+442033334444'])).toBe(false);
    expect(phoneValueMatches(`${prefix}%2b442033334444`, ['2442033334444'])).toBe(true);
  });

  it.each(['', 'short', ' '.repeat(40), 'ab'.repeat(16), 'a'.repeat(63), 'é'.repeat(15)])('fails closed for an unusable key %j', (key) => {
    vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', key);
    expect(erasureKeyBytes).toThrow(/DATA_SUBJECT_ERASURE_KEY/);
    expect(() => anonymizeEmail(EMAIL)).toThrow(/DATA_SUBJECT_ERASURE_KEY/);
    expect(() => subjectLedgerKey(EMAIL)).toThrow(/DATA_SUBJECT_ERASURE_KEY/);
  });

  it.each([
    ['ab'.repeat(32), Buffer.from('ab'.repeat(32), 'hex')],
    ['ab'.repeat(40), Buffer.from('ab'.repeat(40), 'hex')],
    ['k'.repeat(32), Buffer.from('k'.repeat(32), 'utf8')],
    ['é'.repeat(16), Buffer.from('é'.repeat(16), 'utf8')],
  ])('decodes a usable key to at least 32 bytes', (key, expected) => {
    vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', key);
    expect(erasureKeyBytes()).toEqual(expected);
    expect(erasureKeyBytes().length).toBeGreaterThanOrEqual(32);
  });

  it('distinguishes keyed, legacy, and profile-derived erased aliases', () => {
    expect(parseErasedAlias(anonymizeEmail(EMAIL))).toEqual({ kind: 'keyed', hash: anonymizeEmail(EMAIL).slice(7, 39) });
    expect(parseErasedAlias(legacyAnonymizeEmail(EMAIL))?.kind).toBe('legacy');
    expect(parseErasedAlias(volunteerErasedAlias(EMAIL, 'profile-1'))?.kind).toBe('derived');
  });

  it('generates fresh capabilities instead of deriving them from a record id', () => {
    const first = freshErasedCapability();
    expect(isErasedCapability(first)).toBe(true);
    expect(freshErasedCapability()).not.toBe(first);
    expect(isErasedCapability('erased.profile-1')).toBe(false);
  });

  it.each([
    'ada@example.com', '<ADA@EXAMPLE.COM>', '**ada@example.com**.',
    'other/ada@example.com', 'other&ada@example.com', 'other=ada@example.com', 'other?ada@example.com',
    '?email=ada@example.com', '/ada@example.com', 'https://example.org/ada@example.com', 'mailto:ada@example.com',
    '_ada@example.com_', '~ada@example.com~', '|ada@example.com|', '{ada@example.com}',
    'contact **ada@example.com**', "'ada@example.com'", '`ada@example.com`',
    '(ada@example.com)...', '+1 (555) 123-4567', 'actor=user_ada', 'record: reg_ada',
  ])('matches a complete identifier in %s', (value) => {
    expect(valueMentionsSubject(value, [EMAIL], [PHONE], ['user_ada', 'reg_ada'])).toBe(true);
    expect(redactString(value, bag)).not.toBe(value);
  });

  it.each([
    '?email=not-ada@example.com', '/ada@example.com.evil', '&x_ada@example.com',
    'not-ada@example.com', "not'ada@example.com", 'ada@example.com.evil',
    '_ada@example.com', '~ada@example.com', '|ada@example.com',
    'contact _ada@example.com', 'contact ~ada@example.com', 'contact |ada@example.com',
    '_ada@example.com~', 'x_ada@example.com_',
    'ada@example.com-extra', '+155512345678', 'user_ada_extra', 'reg_ada_extra', 'Ada Lovelace',
  ])('preserves a different person or longer token in %s', (value) => {
    expect(valueMentionsSubject(value, [EMAIL], [PHONE], ['user_ada', 'reg_ada'])).toBe(false);
    expect(redactString(value, bag)).toBe(value);
  });

  it.each([
    ['Call 1-555-123-4567. 2 guests', 'Call [redacted]. 2 guests'],
    ['1-555-123-4567 2 guests', '[redacted] 2 guests'],
    ['Ref 7 1-555-123-4567', 'Ref 7 [redacted]'],
    ['Ref 7. 1-555-123-4567. 2 guests', 'Ref 7. [redacted]. 2 guests'],
    ['Phones: 1-555-123-4567 1-555-987-6543', 'Phones: [redacted] 1-555-987-6543'],
    ['1. 1-555-123-4567', '1. [redacted]'],
    ['Tel 1-555-123-4567\n12 Main St', 'Tel [redacted]\n12 Main St'],
    ['1-555-123-4567, 123', '[redacted], 123'],
    ['1-555-123-4567. 123', '[redacted]. 123'],
  ])('redacts the subject phone beside numeric prose: %s', (value, expected) => {
    expect(valueMentionsSubject(value, [], [PHONE])).toBe(true);
    expect(redactString(value, bag)).toBe(expected);
  });

  it.each(['915551234567', '1-555-123-45678', '91-555-123-4567'])('rejects digit substrings of a longer phone: %s', (value) => {
    expect(valueMentionsSubject(value, [], [PHONE])).toBe(false);
    expect(redactString(value, bag)).toBe(value);
  });

  it('matches JSON keys and numeric phones without treating arbitrary numbers as identities', () => {
    expect(valueMentionsSubject({ [EMAIL]: ['unrelated'] }, [EMAIL], [])).toBe(true);
    expect(valueMentionsSubject({ phone: 15551234567 }, [], [PHONE])).toBe(true);
    expect(valueMentionsSubject({ phone: 155512345678 }, [], [PHONE])).toBe(false);
    expect(valueMentionsSubject({ phone: 15551234567.5 }, [], [PHONE])).toBe(false);
  });

  it('rewrites receipt email keys and values, preserving timestamps, neighbors, and collisions', () => {
    const timestamp = new Date('2026-01-01');
    const key = subjectLedgerKey(EMAIL);
    const receipt = {
      [EMAIL]: 'first', [key]: 'second', timestamp,
      note: `Completed ${EMAIL}. grace@example.com and not-${EMAIL} are unchanged.`,
      ids: ['user_ada', 15551234567],
    };
    expect(rewriteReceiptEmails(receipt, EMAIL)).toEqual({
      [key]: ['first', 'second'], timestamp,
      note: `Completed ${key}. grace@example.com and not-${EMAIL} are unchanged.`,
      ids: ['user_ada', 15551234567],
    });
  });

  it('rewrites only discovered plaintext ledger rows without advancing their progress clock', async () => {
    const updatedAt = new Date('2026-01-01');
    const rows = [
      { id: 'ada', subjectEmail: ' ADA@EXAMPLE.COM ', status: 'COMPLETED', type: 'EXPORT', updatedAt },
      { id: 'grace', subjectEmail: 'grace@example.com', status: 'COMPLETED', type: 'EXPORT', updatedAt },
    ];
    const db = { dataSubjectRequest: {
      findMany: vi.fn().mockResolvedValueOnce([rows[0]]).mockResolvedValueOnce(rows),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => {
        Object.assign(rows.find((row) => row.id === where.id)!, data);
      }),
    } };
    expect(await claimSubjectLedger(db, EMAIL)).toEqual([rows[0]]);
    expect(rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(EMAIL), updatedAt });
    expect(rows[1]).toMatchObject({ subjectEmail: 'grace@example.com', updatedAt });
    expect(db.dataSubjectRequest.findMany.mock.calls[1][0]).toEqual({ where: { id: { in: ['ada'] } } });
  });

  it('retries a ledger rewrite after concurrent progress without restoring the stale timestamp', async () => {
    const old = new Date('2026-01-01');
    const current = new Date('2026-01-02');
    const row = { id: 'ada', subjectEmail: EMAIL, status: 'COMPLETED', type: 'ERASURE', updatedAt: old };
    let raced = false;
    const db = { dataSubjectRequest: {
      findMany: async () => [{ ...row }],
      update: async ({ where, data }: { where: { id: string; updatedAt?: Date }; data: object }) => {
        if (!raced) { row.updatedAt = current; raced = true; }
        if (where.updatedAt && where.updatedAt.getTime() !== row.updatedAt.getTime()) throw { code: 'P2025' };
        Object.assign(row, data);
        return { ...row };
      },
    } };
    const result = await claimSubjectLedger(db, EMAIL);
    expect(row).toMatchObject({ subjectEmail: subjectLedgerKey(EMAIL), updatedAt: current });
    expect(result).toEqual([row]);
  });

  it.each(Object.keys(PHONE_COLUMNS) as Array<keyof typeof PHONE_COLUMNS>)('uses the mapped phone column for %s', async (table) => {
    const column = PHONE_COLUMNS[table][0];
    expect(await findIdsByPhone({}, table, column, [PHONE])).toBeNull();
    let sql = '';
    const db = { $queryRaw: async (query: { sql: string }) => { sql = query.sql; return [{ id: 'match' }]; } };
    expect(await findIdsByPhone(db, table, column, [PHONE])).toEqual(['match']);
    expect(sql).toContain(`regexp_replace("${column}"`);
  });

  it('fails closed on a missing or malformed ledger read', async () => {
    await expect(claimSubjectLedger({} as never, EMAIL)).rejects.toThrow(/cannot read DataSubjectRequest/);
    const failure = new Prisma.PrismaClientKnownRequestError('Ledger read failed', {
      code: 'P2024', clientVersion: Prisma.prismaVersion.client,
    });
    const db = { dataSubjectRequest: { findMany: async () => { throw failure; } } } satisfies Parameters<typeof claimSubjectLedger>[0];
    await expect(claimSubjectLedger(db, EMAIL)).rejects.toBe(failure);
  });
});

type RequestRow = {
  id: string; subjectEmail: string; status: string; type: string;
  activeErasureKey: string | null; updatedAt: Date;
};

function requestDb(rows: RequestRow[]) {
  const receipts: object[] = [];
  const dataSubjectRequest = {
    findUnique: vi.fn(async ({ where }: { where: { activeErasureKey: string } }) => rows.find(row => row.activeErasureKey === where.activeErasureKey) ?? null),
    findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; type?: string; status?: string } }) =>
      rows.filter((row) => (!where.id || where.id.in.includes(row.id)) &&
        (!where.type || row.type === where.type) && (!where.status || row.status === where.status))
        .map((row) => ({ ...row }))),
    updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => {
      const row = rows.find((row) => row.id === where.id);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => {
      const row = rows.find((row) => row.id === where.id)!;
      Object.assign(row, data);
      return row;
    }),
    create: vi.fn(async ({ data }: { data: Omit<RequestRow, 'id' | 'updatedAt'> }) => {
      if (rows.some((row) => row.activeErasureKey === data.activeErasureKey)) throw { code: 'P2002' };
      const row = { ...data, id: `request-${rows.length}`, updatedAt: new Date() };
      rows.push(row);
      return row;
    }),
  };
  const tx = { dataSubjectRequest, auditLog: { create: async ({ data }: { data: object }) => { receipts.push(data); } } };
  const transaction = vi.fn(async (write: (db: typeof tx) => Promise<unknown>) => write(tx));
  return { db: { ...tx, $transaction: transaction } as unknown as DataSubjectTransactionalDb, rows, receipts, transaction, dataSubjectRequest };
}

describe('unwired active erasure admission', () => {
  const input = { subjectEmail: EMAIL, requestedByClerkId: 'admin' };

  it('releases a watchdog-failed claim so a retry can be admitted', async () => {
    const key = subjectLedgerKey(EMAIL);
    const old = new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000);
    const row = { id: 'old', subjectEmail: key, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: key, requestedAt: old, updatedAt: old };
    const state = requestDb([row]);
    await flagStaleProcessingDataSubjectRequests(new Date(), { db: state.db as unknown as DsarWatchdogDb });
    expect(row).toMatchObject({ status: 'FAILED', activeErasureKey: null });
    await createErasureRequest(state.db, input);
    expect(state.rows[1]).toMatchObject({ status: 'PROCESSING', activeErasureKey: key });
    expect(state.receipts).toEqual([expect.objectContaining({ entityId: 'old', action: 'data_subject.watchdog_failed' })]);
  });

  it('stores a keyed processing claim and translates unique-claim conflicts', async () => {
    const { db, rows, dataSubjectRequest } = requestDb([]);
    await createErasureRequest(db, input);
    expect(rows).toEqual([expect.objectContaining({ subjectEmail: subjectLedgerKey(EMAIL), activeErasureKey: subjectLedgerKey(EMAIL), status: 'PROCESSING' })]);
    // Two callers can both discover an empty history; the unique write arbitrates.
    dataSubjectRequest.findMany.mockResolvedValue([]);
    await expect(createErasureRequest(db, input)).rejects.toThrow(/already processing/);
    expect(rows).toHaveLength(1);
  });

  it.each([EMAIL, ' ADA@EXAMPLE.COM '])('rejects a live historical request for input %s without writing', async (subjectEmail) => {
    const state = requestDb([{ id: 'old', subjectEmail: EMAIL.toUpperCase(), type: 'ERASURE', status: 'PROCESSING', activeErasureKey: null, updatedAt: new Date() }]);
    await expect(createErasureRequest(state.db, { ...input, subjectEmail })).rejects.toThrow(/already processing/);
    expect(state.rows[0].subjectEmail).toBe(EMAIL.toUpperCase());
    expect(state.dataSubjectRequest.create).not.toHaveBeenCalled();
    expect(state.receipts).toEqual([]);
  });

  it('retires a stale claim in a Serializable transaction with an audit receipt before retry', async () => {
    const key = subjectLedgerKey(EMAIL);
    const state = requestDb([{ id: 'old', subjectEmail: key, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: key, updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) }]);
    await createErasureRequest(state.db, input);
    expect(state.rows[0]).toMatchObject({ status: 'FAILED', activeErasureKey: null });
    expect(state.rows[1]).toMatchObject({ status: 'PROCESSING', activeErasureKey: key });
    expect(state.receipts).toEqual([expect.objectContaining({ entityId: 'old', action: 'data_subject.watchdog_failed' })]);
    expect(state.transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'Serializable' }));
  });

  it('rewrites a stale plaintext request and keeps every admission writer record free of the subject email', async () => {
    const state = requestDb([{ id: 'legacy', subjectEmail: EMAIL, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: null, updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) }]);
    await createErasureRequest(state.db, input);
    expect(state.rows[0]).toMatchObject({ subjectEmail: subjectLedgerKey(EMAIL), status: 'FAILED', activeErasureKey: null });
    expect(state.rows[1]).toMatchObject({ subjectEmail: subjectLedgerKey(EMAIL), status: 'PROCESSING' });
    const records = [...state.dataSubjectRequest.update.mock.calls, ...state.dataSubjectRequest.create.mock.calls].map(([args]) => args.data);
    expect(JSON.stringify([...records, ...state.receipts])).not.toContain(EMAIL);
    expect(state.receipts[0]).toMatchObject({ diff: { subjectKey: subjectLedgerKey(EMAIL) } });
  });

  it('rechecks a stale request inside the transaction and preserves a newly refreshed claim', async () => {
    const key = subjectLedgerKey(EMAIL);
    const state = requestDb([{ id: 'old', subjectEmail: key, type: 'ERASURE', status: 'PROCESSING', activeErasureKey: key, updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) }]);
    const read = state.dataSubjectRequest.findMany.getMockImplementation()!;
    let reads = 0;
    state.dataSubjectRequest.findMany.mockImplementation(async (args) => {
      if (++reads === 3) state.rows[0].updatedAt = new Date();
      return read(args);
    });
    await expect(createErasureRequest(state.db, input)).rejects.toThrow(/already processing/);
    expect(state.rows[0]).toMatchObject({ status: 'PROCESSING', activeErasureKey: key });
    expect(state.rows).toHaveLength(1);
    expect(state.receipts).toEqual([]);
  });
});

it.each([
  ['0044 20 7946 0958', '+44 20 7946 0958'],
  ['+44 20 7946 0958', '0044 20 7946 0958'],
])('shares international phone normalization for lookup and text/JSON: %s', (phone, stored) => {
  const subject = { ...bag, phones: new Set([phone]) };
  expect(phoneValueMatches(stored, [phone])).toBe(true);
  expect(valueMentionsSubject({ nested: [`Call ${stored}.`] }, [], [phone])).toBe(true);
  expect(redactString(`Call ${stored}.`, subject)).toBe('Call [redacted].');
  expect(valueMentionsSubject({ number: 442079460958 }, [], [phone])).toBe(true);
  expect(redactString('Call +44 20 7946 0959.', subject)).toBe('Call +44 20 7946 0959.');
});

// Free-text boundaries deliberately permit adjacent non-ASCII prose. Whole-column
// ownership still requires exact normalized equality.
it.each(['请联系', '連絡先', '연락처', 'संपर्क', 'é', '𐐀'])('redacts email adjoining Unicode prose: %s', (prose) => {
  const text = `${prose}${EMAIL}${prose}`;
  expect(rewriteReceiptEmails(text, EMAIL)).toBe(`${prose}${subjectLedgerKey(EMAIL)}${prose}`);
  expect(redactString(text, bag)).toBe(`${prose}${anonymizeEmail(EMAIL)}${prose}`);
  expect(valueMentionsSubject(text, [EMAIL], [])).toBe(true);
});
it.each(['0000 1234 5678', '00000012345678', '00012345678'])('canonicalizes repeated international prefixes idempotently: %s', (input) => {
  expect(phoneDigits(phoneDigits(input))).toBe(phoneDigits(input));
});
it.each(['.', '-', ' ', '(', ')'])('distinguishes number continuation from a separate group across %s', (separator) => {
  const text = `00442079460958${separator}123`;
  const subject = { ...bag, phones: new Set(['442079460958']) };
  const continues = separator === '.' || separator === '-';
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(!continues);
  expect(redactString(text, subject)).toBe(continues ? text : `[redacted]${separator}123`);
  expect(redactString('00442079460958. Done.', subject)).toBe('[redacted]. Done.');
});
it.each([
  ['5551234567', 'Phones: 555-123-4567 555-987-6543', 'Phones: [redacted] 555-987-6543'],
  ['15551234567', 'Phones: 15551234567 15559876543', 'Phones: [redacted] 15559876543'],
  ['5551234567', 'Call 555-123-4567 (24 hours)', 'Call [redacted] (24 hours)'],
  ['5551234567', '(tel 555-123-4567) 20 guests', '(tel [redacted]) 20 guests'],
  ['5551234567', '555.123.4567 12 guests', '[redacted] 12 guests'],
  ['5551234567', '555 123 4567 12 guests', '[redacted] 12 guests'],
  ['5551234567', 'Order 12 555-123-4567', 'Order 12 [redacted]'],
  ['5551234567', 'IDs 12 555 123 4567', 'IDs 12 [redacted]'],
  ['442079460958', '+44\u00a020\u00a07946\u00a00958', '[redacted]'],
  ['442079460958', '+44\t20\t7946\t0958', '[redacted]'],
  ['442079460958', '+44  20 7946 0958', '[redacted]'],
  ['442079460958', '+44\u202f20\u20037946\u30000958', '[redacted]'],
  ['442079460958', '0000 44 20 7946 0958 12 guests', '[redacted] 12 guests'],
  ...['00 00 ', '0 0 0 0 ', '00-00-', '00 0000', '0 000', '00 '.repeat(3330)].map(prefix =>
    ['442079460958', `${prefix}44 20 7946 0958`, '[redacted]']),
  ['15551234567', '?phone=%2B15551234567&a=1', '?phone=[redacted]&a=1'],
  ['15551234567', '?phone=%2b1-555-123-4567&a=1', '?phone=[redacted]&a=1'],
  ['15551234567', 'https://x.test/v1.15551234567', 'https://x.test/v1.[redacted]'],
  ['5551234567', '12. 555-123-4567, 20 guests', '12. [redacted], 20 guests'],
  ['5551234567', '555--123..4567 555-123-4567', '[redacted] [redacted]'],
])('matches whole phone groups for %s in %s', (phone, text, expected) => {
  const subject = { ...bag, phones: new Set([phone]) };
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
  expect(valueMentionsSubject({ nested: [{ [text]: 'unrelated' }] }, [], subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe(expected);
});
it.each([
  ['442079460958', '+44 20 7946 0958.123'],
  ['5551234567', '555-123-45670'],
  ['5551234567', '555-123-4567-1'],
  ['5551234567', '555-123-4568'],
  ['442079460958', '+44 20 7946 0959'],
  ['15551234567', '155512345678'],
  ['15551234567', 'v15551234567'],
  ['15551234567', '15551234567x'],
  ['5551234567', '555\n123\n4567'],
])('preserves non-subject whole groups for %s in %s', (phone, text) => {
  const subject = { ...bag, phones: new Set([phone]) };
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
  expect(redactString(text, subject)).toBe(text);
});
it.each([
  ['single zero groups', '0 '.repeat(5000)],
  ['double zero groups', '00 '.repeat(3334)],
  ['zero prefix before nonmatching suffix', '00 '.repeat(3330) + '5551234568'],
])('bounds phone matching time for %s', (_label, text) => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  const redactionStart = performance.now();
  const redacted = redactString(text, subject);
  const redactionMs = performance.now() - redactionStart;
  const discoveryStart = performance.now();
  const mentions = valueMentionsSubject(text, [], subject.phones);
  const discoveryMs = performance.now() - discoveryStart;
  expect(redacted).toBe(text);
  expect(mentions).toBe(false);
  expect.soft(redactionMs).toBeLessThan(250);
  expect.soft(discoveryMs).toBeLessThan(250);
});
it.each(['+44 555 123 4567', '%2B44 555 123 4567', '%2b44 555 123 4567'])(
  'preserves the explicit country code in %s', (text) => {
    const subject = { ...bag, phones: new Set(['5551234567']) };
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
    expect(redactString(text, subject)).toBe(text);
  },
);
it('redacts only the separate local phone after an international phone', () => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  const text = 'Call +44 555 123 4567 or 555-123-4567';
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe('Call +44 555 123 4567 or [redacted]');
});
it.each(['(555)123-4567', '(555) 123-4567'])(
  'includes the balanced area-code parenthesis in %s', (text) => {
    const subject = { ...bag, phones: new Set(['5551234567']) };
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
    expect(redactString(text, subject)).toBe('[redacted]');
  },
);
it('accepts stored long local parts while enforcing the total UTF-8 byte cap', async () => {
  const validators = [
    (await import('@/lib/data-subject-rights/alias')).isValidSubjectEmail,
    (await import('@/lib/data-subject-rights/subject')).isValidSubjectEmail,
  ];
  for (const valid of validators) {
    expect(valid(`${'a'.repeat(64)}@example.com`)).toBe(true);
    expect(valid(`${'a'.repeat(65)}@example.com`)).toBe(true);
    expect(valid(`${'值'.repeat(22)}@example.com`)).toBe(true);
    expect(valid(`${'值'.repeat(81)}@example.com`)).toBe(false);
    expect(valid(`a@${'b'.repeat(248)}.com`)).toBe(true);
    expect(valid(`a@${'b'.repeat(249)}.com`)).toBe(false);
    expect(valid('值@例.中国')).toBe(true);
  }
});

// Round 10: only explicit plus prefixes suppress suffix matches, and only
// through a plausible E.164 span (at most 15 raw digits from that prefix).
it.each([
  ['Phones: +1 555 987 6543 555-123-4567', 'Phones: +1 555 987 6543 [redacted]'],
  ['Phones: +15559876543 5551234567', 'Phones: +15559876543 [redacted]'],
  ['+1 (555) 987-6543 (555) 123-4567', '+1 (555) 987-6543 [redacted]'],
  ['Agent 007 555-123-4567', 'Agent 007 [redacted]'],
  ['Ticket 0042 555 123 4567', 'Ticket 0042 [redacted]'],
  ['Ref 12 0044 555 123 4567', 'Ref 12 0044 [redacted]'],
  ['0044 555 123 4567', '0044 [redacted]'],
  ['+123456 555 123 4567', '+123456 [redacted]'],
  ['%2b15559876543 5551234567', '%2b15559876543 [redacted]'],
])('discovers and redacts a separate phone in %s', (text, expected) => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
  expect(valueMentionsSubject({ nested: [{ [text]: 'unrelated' }] }, [], subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe(expected);
});
it.each(['+12345 555 123 4567', '+123456-555-123-4567', '+123456.555.123.4567'])(
  'preserves E.164 suffixes and uninterrupted continuations in %s', (text) => {
    const subject = { ...bag, phones: new Set(['5551234567']) };
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
    expect(redactString(text, subject)).toBe(text);
  },
);
it.each(['+44 (0) 20 7946 0958', '+44 20 7946 0958', '0044 20 7946 0958', '%2B44 (0) 20 7946 0958'])(
  'matches an international phone with an optional explicit trunk group: %s', (text) => {
    const subject = { ...bag, phones: new Set(['442079460958']) };
    expect(valueMentionsSubject({ nested: [text] }, [], subject.phones)).toBe(true);
    expect(redactString(text, subject)).toBe('[redacted]');
  },
);
it.each(['+44 0 20 7946 0958', '+44 (00) 20 7946 0958', '+44 20 (0) 7946 0958'])(
  'does not skip zero groups outside the explicit trunk position: %s', (text) => {
    const subject = { ...bag, phones: new Set(['442079460958']) };
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
    expect(redactString(text, subject)).toBe(text);
  },
);
it('reuses phone groups while matching multiple subject numbers', () => {
  const subject = { ...bag, phones: new Set(['442079460958', '5551234567', '15551230000']) };
  const text = '+44 (0) 20 7946 0958; +1 555 987 6543 555-123-4567; +1 555 123 0000';
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe('[redacted]; +1 555 987 6543 [redacted]; [redacted]');
});

// Round 14 explicitly supersedes the round-10 exclusion for country/trunk 1 only.
const nanpForms = [
  '+1 555 123 4567', '+15551234567', '1-555-123-4567', '1 555 123 4567',
  '1 (555) 123-4567', '%2B15551234567', '%2b15551234567', '1.555-123-4567',
  '0015551234567', '000015551234567',
];
const nationalForms = ['5551234567', '555-123-4567', '(555) 123-4567'];
it.each(nanpForms.flatMap(international => nationalForms.flatMap(national => [
  [national, international, true] as const, [international, national, /^(?:\+1|%2b1)/i.test(international)] as const,
])))('matches NANP forms with subject-side intent: %s => %s (%s)', (phone, text, matches) => {
  const subject = { ...bag, phones: new Set([phone]) };
  expect.soft(redactString(`Call ${text}.`, subject)).toBe(matches ? 'Call [redacted].' : `Call ${text}.`);
  expect.soft(valueMentionsSubject(text, [], subject.phones)).toBe(matches);
  expect.soft(valueMentionsSubject({ nested: [{ [text]: 'unrelated' }] }, [], subject.phones)).toBe(matches);
  expect.soft(phoneValueMatches(text, [phone])).toBe(matches);
  expect.soft(phoneValueMatches(text, new Set([phone]))).toBe(matches);
  expect.soft(valueMentionsSubject(Number(phoneDigits(text)), [], subject.phones)).toBe(matches);
});
it.each(['5551234567', '15551234567'])('preserves non-NANP prefixes and longer tokens for %s', phone => {
  const subject = { ...bag, phones: new Set([phone]) };
  for (const text of [
    '+44 555 123 4567', '%2B44 555 123 4567', '+2 555 123 4567',
    '+11 555 123 4567', '2-555-123-4567', '11-555-123-4567',
    '155512345678', '555-123-4567-1', 'v15551234567', '15551234567x',
  ]) {
    expect.soft(redactString(text, subject), text).toBe(text);
    expect.soft(valueMentionsSubject(text, [], subject.phones), text).toBe(false);
    if (!/[vx]/.test(text)) expect.soft(phoneValueMatches(text, [phone]), text).toBe(false);
  }
});

// Round 16: only an explicitly supplied +1 authorizes national-form expansion.
it.each([
  ['13812345678', '3812345678', false],
  ['15551234567', '555-123-4567', false],
  ['1-555-123-4567', '555-123-4567', false],
  ['0015551234567', '555-123-4567', false],
  ['%2B0015551234567', '555-123-4567', false],
  ['+15551234567', '555-123-4567', true],
  ['%2B15551234567', '555-123-4567', true],
  ['5551234567', '1-555-123-4567', true],
  ['15551234567', '+1 555 123 4567', true],
])('preserves supplied country-code intent: %s => %s (%s)', (phone, text, matches) => {
  const subject = { ...bag, phones: new Set([phone]) };
  expect(redactString(text, subject)).toBe(matches ? '[redacted]' : text);
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(matches);
  expect(valueMentionsSubject({ [text]: text }, [], subject.phones)).toBe(matches);
  expect(valueMentionsSubject(Number(phoneDigits(text)), [], subject.phones)).toBe(matches);
  expect(phoneValueMatches(text, [phone])).toBe(matches);
  expect(phoneValueMatches(text, subject.phones)).toBe(matches);
});


it('shares the exact email identity functions across existing public entry points', async () => {
  const alias = await import('@/lib/data-subject-rights/alias');
  const subject = await import('@/lib/data-subject-rights/subject');
  const publicApi = await import('@/lib/data-subject-rights');
  expect(alias.normalizeSubjectEmail).toBe(subject.normalizeSubjectEmail);
  expect(alias.isValidSubjectEmail).toBe(subject.isValidSubjectEmail);
  expect(publicApi.normalizeSubjectEmail).toBe(alias.normalizeSubjectEmail);
  expect(publicApi.isValidSubjectEmail).toBe(alias.isValidSubjectEmail);
});
// Preserve #493 boundary regressions, with #491 spaced foreign prefixes now explicit.
it.each([
  ["5551234567", "+ 44 555 123 4567", "+ 44 [redacted]"],
  ["5551234567", "+\t44 555 123 4567", "+\t44 [redacted]"],
  ["5551234567", "%2B 44 555 123 4567", "%2B 44 [redacted]"],
  ["5551234567", "+ 44 555 123 4567", "+ 44 [redacted]"],
  ["5551234567", "Ages 18+ 555-123-4567", "Ages 18+ [redacted]"],
  ["5551234567", "Ages 18%2B 555-123-4567", "Ages 18%2B [redacted]"],
  ["5551234567", "C++ 5551234567", "C++ [redacted]"],
  ["5551234567", "C+%2B 5551234567", "C+%2B [redacted]"],
  ["5551234567", "Google+ 555 123 4567", "Google+ [redacted]"],
  ["5551234567", "Google%2B 555 123 4567", "Google%2B [redacted]"],
  ["5551234567", "Rating 4+ 5551234567", "Rating 4+ [redacted]"],
  ["5551234567", "Rating 4%2B 5551234567", "Rating 4%2B [redacted]"],
  ["5551234567", "9+ 44 555 123 4567", "9+ 44 [redacted]"],
  ["5551234567", "9%2B 44 555 123 4567", "9%2B 44 [redacted]"],
  ["5551234567", "++ 44 555 123 4567", "++ 44 [redacted]"],
  ["5551234567", "+%2B 44 555 123 4567", "+%2B 44 [redacted]"],
  ["5551234567", "Save 100%+ 555-123-4567", "Save 100%+ [redacted]"],
  ["5551234567", "rock'n'+ 555 123 4567", "rock'n'+ [redacted]"],
  ["442079460958", "x%+ 44 20 7946 0958", "x%+ [redacted]"],
  ["5551234567", "x!+ 1 555 123 4567", "x!+ [redacted]"],
  ["5551234567", "Café+ 12 555 123 4567", "Café+ 12 [redacted]"],
  ["5551234567", "電話5551234567", "電話[redacted]"],
  ["5551234567", "電話番号は5551234567です", "電話番号は[redacted]です"],
  ["5551234567", "电话5551234567", "电话[redacted]"],
  ["5551234567", "전화5551234567", "전화[redacted]"],
  ["5551234567", "5551234567です", "[redacted]です"],
  ["5551234567", "電話555-123-4567まで", "電話[redacted]まで"],
  ["5551234567", "(555) 123-4567へ", "[redacted]へ"],
  ["5551234567", "тел5551234567", "тел[redacted]"],
  ["5551234567", "Τηλ5551234567", "Τηλ[redacted]"],
  ["5551234567", "هاتف5551234567", "هاتف[redacted]"],
  ["5551234567", "é5551234567", "é[redacted]"],
  ["5551234567", "5551234567é", "[redacted]é"],
  ["5551234567", "nº5551234567", "nº[redacted]"],
  ["5551234567", "555-123-4567¹", "[redacted]¹"],
  ["5551234567", "555-123-4567²", "[redacted]²"],
  ["5551234567", "Café+ 12 555 123 4567", "Café+ 12 [redacted]"],
  ["5551234567", "Café%2B 12 555 123 4567", "Café%2B 12 [redacted]"],
  ["5551234567", "की+ 12 555 123 4567", "की+ 12 [redacted]"],
  ["5551234567", "की%2B 12 555 123 4567", "की%2B 12 [redacted]"],
  ["5551234567", "ราคานี้+ 12 555 123 4567", "ราคานี้+ 12 [redacted]"],
  ["5551234567", "ราคานี้%2B 12 555 123 4567", "ราคานี้%2B 12 [redacted]"],
  ["5551234567", "​+ 12 555 123 4567", "​+ 12 [redacted]"],
  ["5551234567", "​%2B 12 555 123 4567", "​%2B 12 [redacted]"],
  ["5551234567", "😀+ 12 555 123 4567", "😀+ 12 [redacted]"],
  ["5551234567", "😀%2B 12 555 123 4567", "😀%2B 12 [redacted]"],
  ["5551234567", "Phones: 555-123-4567 555-987-6543", "Phones: [redacted] 555-987-6543"],
  ["15551234567", "Phones: 15551234567 15559876543", "Phones: [redacted] 15559876543"],
  ["5551234567", "Call 555-123-4567 (24 hours)", "Call [redacted] (24 hours)"],
  ["5551234567", "(tel 555-123-4567) 20 guests", "(tel [redacted]) 20 guests"],
  ["5551234567", "555.123.4567 12 guests", "[redacted] 12 guests"],
  ["5551234567", "555 123 4567 12 guests", "[redacted] 12 guests"],
  ["5551234567", "Order 12 555-123-4567", "Order 12 [redacted]"],
  ["5551234567", "IDs 12 555 123 4567", "IDs 12 [redacted]"],
  ["442079460958", "+44 20 7946 0958", "[redacted]"],
  ["442079460958", "+44\t20\t7946\t0958", "[redacted]"],
  ["442079460958", "+44  20 7946 0958", "[redacted]"],
  ["442079460958", "+44 20 7946　0958", "[redacted]"],
  ["442079460958", "0000 44 20 7946 0958 12 guests", "[redacted] 12 guests"],
  ["442079460958", "00 00 44 20 7946 0958", "[redacted]"],
  ["442079460958", "0 0 0 0 44 20 7946 0958", "[redacted]"],
  ["442079460958", "00-00-44 20 7946 0958", "[redacted]"],
  ["442079460958", "00 000044 20 7946 0958", "[redacted]"],
  ["442079460958", "0 00044 20 7946 0958", "[redacted]"],
  ["15551234567", "?phone=%2B15551234567&a=1", "?phone=[redacted]&a=1"],
  ["15551234567", "?phone=%2b1-555-123-4567&a=1", "?phone=[redacted]&a=1"],
  ["15551234567", "https://x.test/v1.15551234567", "https://x.test/v1.[redacted]"],
  ["5551234567", "12. 555-123-4567, 20 guests", "12. [redacted], 20 guests"],
  ["5551234567", "555--123..4567 555-123-4567", "[redacted] [redacted]"],
  ["442079460958", "+44 20 7946 0958.123", "+44 20 7946 0958.123"],
  ["5551234567", "555-123-45670", "555-123-45670"],
  ["5551234567", "555-123-4567-1", "555-123-4567-1"],
  ["5551234567", "555-123-4568", "555-123-4568"],
  ["442079460958", "+44 20 7946 0959", "+44 20 7946 0959"],
  ["15551234567", "155512345678", "155512345678"],
  ["15551234567", "v15551234567", "v15551234567"],
  ["15551234567", "15551234567x", "15551234567x"],
  ["5551234567", "555\n123\n4567", "555\n123\n4567"],
  ["5551234567", "Phones: +1 555 987 6543 555-123-4567", "Phones: +1 555 987 6543 [redacted]"],
  ["5551234567", "Phones: +15559876543 5551234567", "Phones: +15559876543 [redacted]"],
  ["5551234567", "+1 (555) 987-6543 (555) 123-4567", "+1 (555) 987-6543 [redacted]"],
  ["5551234567", "Agent 007 555-123-4567", "Agent 007 [redacted]"],
  ["5551234567", "Ticket 0042 555 123 4567", "Ticket 0042 [redacted]"],
  ["5551234567", "Ref 12 0044 555 123 4567", "Ref 12 0044 [redacted]"],
  ["5551234567", "0044 555 123 4567", "0044 [redacted]"],
  ["5551234567", "+123456 555 123 4567", "+123456 [redacted]"],
  ["5551234567", "%2b15559876543 5551234567", "%2b15559876543 [redacted]"],
  ["5551234567", "+12345 555 123 4567", "+12345 555 123 4567"],
  ["5551234567", "+123456-555-123-4567", "+123456-555-123-4567"],
  ["5551234567", "+123456.555.123.4567", "+123456.555.123.4567"],
  ["5551234567", "+44 (0) 20 7946 0958", "+44 (0) 20 7946 0958"],
  ["5551234567", "+44 20 7946 0958", "+44 20 7946 0958"],
  ["5551234567", "0044 20 7946 0958", "0044 20 7946 0958"],
  ["5551234567", "%2B44 (0) 20 7946 0958", "%2B44 (0) 20 7946 0958"],
  ["5551234567", "+44 0 20 7946 0958", "+44 0 20 7946 0958"],
  ["5551234567", "+44 (00) 20 7946 0958", "+44 (00) 20 7946 0958"],
  ["5551234567", "+44 20 (0) 7946 0958", "+44 20 (0) 7946 0958"],
  ["819012345678", "電話+819012345678", "電話[redacted]"],
  ["819012345678", "電話%2B819012345678", "電話[redacted]"],
  ["819012345678", "電話%2b819012345678", "電話[redacted]"],
  ["79123456789", "тел+7 912 345 67 89", "тел[redacted]"],
  ["79123456789", "тел%2B7 912 345 67 89", "тел[redacted]"],
  ["79123456789", "тел%2b7 912 345 67 89", "тел[redacted]"],
  ["971501234567", "هاتف+971 50 123 4567", "هاتف[redacted]"],
  ["971501234567", "هاتف%2B971 50 123 4567", "هاتف[redacted]"],
  ["971501234567", "هاتف%2b971 50 123 4567", "هاتف[redacted]"],
  ["5551234567", "電話+1 555 123 4567", "電話[redacted]"],
  ["5551234567", "電話%2B1 555 123 4567", "電話[redacted]"],
  ["5551234567", "電話%2b1 555 123 4567", "電話[redacted]"],
  ["442079460958", "電話+44 20 7946 0958", "電話[redacted]"],
  ["442079460958", "電話%2B44 20 7946 0958", "電話[redacted]"],
  ["442079460958", "電話%2b44 20 7946 0958", "電話[redacted]"],
  ["33123456789", "Tél+33 1 23 45 67 89", "Tél+33 1 23 45 67 89"],
  ["33123456789", "Tél%2B33 1 23 45 67 89", "Tél%2B33 1 23 45 67 89"],
  ["33123456789", "Tél%2b33 1 23 45 67 89", "Tél%2b33 1 23 45 67 89"],
  ["8613812345678", "电话+86 138 1234 5678", "电话[redacted]"],
  ["8613812345678", "电话%2B86 138 1234 5678", "电话[redacted]"],
  ["8613812345678", "电话%2b86 138 1234 5678", "电话[redacted]"],
  ["821012345678", "전화+82 10 1234 5678", "전화[redacted]"],
  ["821012345678", "전화%2B82 10 1234 5678", "전화[redacted]"],
  ["821012345678", "전화%2b82 10 1234 5678", "전화[redacted]"],
  ["919876543210", "संपर्क+91 98765 43210", "संपर्क[redacted]"],
  ["919876543210", "संपर्क%2B91 98765 43210", "संपर्क[redacted]"],
  ["919876543210", "संपर्क%2b91 98765 43210", "संपर्क[redacted]"],
  ["819012345678", "連絡先+81 90 1234 5678", "連絡先[redacted]"],
  ["819012345678", "連絡先%2B81 90 1234 5678", "連絡先[redacted]"],
  ["819012345678", "連絡先%2b81 90 1234 5678", "連絡先[redacted]"],
  ["5551234567", "+44 555 123 4567", "+44 555 123 4567"],
  ["5551234567", "%2B44 555 123 4567", "%2B44 555 123 4567"],
  ["5551234567", "%2b44 555 123 4567", "%2b44 555 123 4567"],
  ["5551234567", "+2 555 123 4567", "+2 555 123 4567"],
  ["5551234567", "+11 555 123 4567", "+11 555 123 4567"],
  ["5551234567", "2-555-123-4567", "2-555-123-4567"],
  ["5551234567", "11-555-123-4567", "11-555-123-4567"],
  ["5551234567", "155512345678", "155512345678"],
  ["5551234567", "v15551234567", "v15551234567"],
  ["5551234567", "15551234567x", "15551234567x"],
  ["5551234567", "+15551234567", "[redacted]"],
  ["5551234567", "+1 555 123 4567", "[redacted]"],
  ["5551234567", "%2B15551234567", "[redacted]"],
  ["5551234567", "%2b15551234567", "[redacted]"],
  ["5551234567", "#5551234567", "#5551234567"],
  ["5551234567", "id_5551234567", "id_5551234567"],
  ["5551234567", "5551234567_x", "5551234567_x"],
  ["5551234567", "order #555-123-4567", "order #555-123-4567"],
  ["5551234567", "phone_5551234567", "phone_5551234567"],
  ["5551234567", "5551234567_cell", "5551234567_cell"],
  ["5551234567", "bob_5551234567@example.com", "bob_5551234567@example.com"],
  ["5551234567", "user_5551234567_profile.png", "user_5551234567_profile.png"],
  ["5551234567", "export_5551234567_v2", "export_5551234567_v2"],
  ["5551234567", "+ 1 555 123 4567", "+ [redacted]"],
  ["5551234567", "+ 44 555 123 4567", "+ 44 [redacted]"],
  ["5551234567", "%2b 44 555 123 4567", "%2b 44 [redacted]"],
])('preserves phone boundary behavior for subject %s in %s', (phone, text, expected) => {
  const subject = { ...bag, emails: [], phones: new Set([phone]) };
  expect(redactString(text, subject)).toBe(expected);
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(expected !== text);
  expect(valueMentionsSubject({ nested: [{ [text]: text }] }, [], subject.phones)).toBe(expected !== text);
});
it.each([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!$%'*+^`{|}~", 'é', '中', '١', '𝟙', '𐐀'].flatMap(glue =>
  ['+ ', '%2B '].flatMap(prefix => [
    ['5551234567', '555-123-4567'], ['5551234567', '1 555 123 4567'], ['442079460958', '44 20 7946 0958'],
  ].map(([phone, formatted]) => [phone!, `x${glue}${prefix}${formatted}`, `x${glue}${prefix}[redacted]`]))))(
  'redacts subject %s after every phone glue and spaced plus: %s', (phone, text, expected) => {
    const subject = { ...bag, phones: new Set([phone]) };
    expect.soft(valueMentionsSubject(text, [], subject.phones)).toBe(true);
    expect.soft(valueMentionsSubject({ [text]: null }, [], subject.phones)).toBe(true);
    expect.soft(redactString(text, subject)).toBe(expected);
  },
);
it('merges a phone span overlapping a subject email without leaving its domain', () => {
  const subject = { ...bag, emails: ['1234@example.com'], phones: new Set(['4155551234']) };
  const text = '415 555 1234@example.com';
  expect(valueMentionsSubject(text, subject.emails, subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe('[redacted]');
});
it.each([
  ['555-123-4567x2', '[redacted]'], ['5551234567ext23', '[redacted]'],
  ['5551234567ext.23', '[redacted]'], ['5551234567x5551234567', '[redacted]'],
  ['5551234567ext.4155551234', '[redacted]'],
])('redacts a complete phone at an extension boundary: %s', (text, expected) => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  expect(valueMentionsSubject({ [text]: text }, [], subject.phones)).toBe(true);
  expect(redactString(text, subject)).toBe(expected);
});
it('documents syntax-only extension matching in product-code prose', () => {
  const subject = { ...bag, emails: [], phones: new Set(['1234567']) };
  expect(valueMentionsSubject('SKU 1234567x2', [], subject.phones)).toBe(true);
  expect(redactString('SKU 1234567x2', subject)).toBe('SKU [redacted]');
});
it.each(['a5551234567', '5551234567x', '5551234567ext', '5551234567x2abc',
  '5551234567x2_', '5551234567ext.23#', 'id_5551234567x2', '#5551234567ext.23',
  '55512345678_cell', '#95551234567', '+44 5551234567x2', '555.123.4567.8901'])(
  'preserves foreign or incomplete phone tokens at label boundaries: %s', text => {
    const subject = { ...bag, phones: new Set(['5551234567']) };
    expect(valueMentionsSubject(text, [], subject.phones)).toBe(false);
    expect(redactString(text, subject)).toBe(text);
  },
);
it('merges overlapping accepted phone spans and reaches a fixed point', () => {
  const subject = { ...bag, phones: new Set(['4156283471', '6283471962']) };
  const text = 'Call 415 628 3471 962 today';
  expect(valueMentionsSubject(text, [], subject.phones)).toBe(true);
  const redacted = redactString(text, subject);
  expect(redacted).toBe('Call [redacted] today');
  expect(redactString(redacted, subject)).toBe(redacted);
});
it.each([
  ['no digit groups', 'ordinary text '.repeat(1000), false],
  ['no parenthesis opener', 'ordinary text '.repeat(1000) + '5551234567', true],
])('avoids a parenthesis walk when no digit group has an opener: %s', (_kind, text, mentions) => {
  let reads = 0;
  const counted = new Proxy(Object(text) as object, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(text) : value;
    },
  }) as unknown as string;
  const subject = { ...bag, emails: [], phones: new Set(['5551234567']) };
  const result = redactString(counted, subject);
  expect(reads).toBeLessThan(20);
  expect(result).toBe(mentions ? text.replace('5551234567', '[redacted]') : text);
});
it('scans nested parentheses once across matching zero-prefix starts', () => {
  const text = '(00 '.repeat(20000) + '5551234567' + ')'.repeat(20000);
  const subject = { ...bag, phones: new Set(['5551234567']) };
  // Count indexed character reads in the real scanner. Native string methods
  // keep their normal receivers; only direct character access is instrumented.
  // A repeated parenthesis scan is quadratic and exceeds this linear budget,
  // regardless of worker scheduling or GC pauses.
  let reads = 0;
  const counted = new Proxy(Object(text) as object, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads += 1;
        if (reads >= text.length * 6) throw new Error('phone scan exceeded linear character-read budget');
      }
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(text) : value;
    },
  }) as unknown as string;
  const result = redactString(counted, subject);
  expect(reads).toBeGreaterThan(text.length);
  expect(reads).toBeLessThan(text.length * 6);
  expect(result).toBe('([redacted]' + ')'.repeat(20000));
});
it.each(['+1 (555) 123-4567', '0044 20 7946 0958', '%2B15551234567', '15551234567'])(
  'normalizes array and Set subject phones identically: %s', phone => {
    for (const stored of ['5551234567', '15551234567', '442079460958', '2442079460958', '123456']) {
      expect(phoneValueMatches(stored, [phone])).toBe(phoneValueMatches(stored, new Set([phone])));
    }
  },
);

it('documents the difference between attached free-text extensions and whole-column lookup', () => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  expect(redactString('555-123-4567x2', subject)).toBe('[redacted]');
  expect(phoneValueMatches('555-123-4567x2', subject.phones)).toBe(false);
  expect(KNOWN_LIMITS.join(' ')).toContain('Whole-column phone lookup does not recognize extensions');
});
it('documents that spaced extensions can retain subject digits', () => {
  const subject = { ...bag, phones: new Set(['5551234567']) };
  expect(redactString('555-123-4567 x5551234567', subject)).toBe('[redacted] x5551234567');
  expect(KNOWN_LIMITS.join(' ')).toContain('Spaced extensions are not consumed');
  const guide = readFileSync('docs/user/operations-admin-how-to.md', 'utf8');
  expect(guide).toContain('Spaced extensions are not consumed');
  expect(guide).not.toContain('an extension cannot retain another copy');
});
it('documents ASCII-subject collisions with internationalized mailbox local parts', () => {
  vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', 'a'.repeat(64));
  expect(redactString('李ada@example.com', bag)).toBe(`李${anonymizeEmail(EMAIL)}`);
  expect(valueMentionsSubject('李ada@example.com', [EMAIL], new Set())).toBe(true);
  expect(KNOWN_LIMITS.join(' ')).toContain('An ASCII subject can match inside a different SMTPUTF8 mailbox');
});
it('keeps invoice retention separate from phone matching guidance', () => {
  const guide = readFileSync('docs/user/operations-admin-how-to.md', 'utf8');
  expect(guide).toContain('still block a phone match');
  expect(guide).toContain('### Invoice links after erasure');
  expect(guide.indexOf('### Invoice links after erasure')).toBeGreaterThan(guide.indexOf('whole-column phone lookup compares canonical digits'));
});

// #491: retain the registration while requiring frozen-oracle recall across whitespace.
it.each(['+ ', '+\t', '+\u00a0', '+\u2003', '%2B ', '%2b\t'])(
  'keeps a spaced foreign prefix explicit: %s', prefix => {
    const subject = { ...bag, emails: [], phones: new Set(['5551234567']) };
    const foreign = `${prefix}44 555 123 4567`;
    const expected = `${prefix}44 [redacted]`;
    expect(mainRedact(foreign, subject)).toBe(expected);
    expect(mainMentions(foreign, [], subject.phones)).toBe(true);
    expect(valueMentionsSubject(foreign, [], subject.phones)).toBe(true);
    expect(redactString(foreign, subject)).toBe(expected);
    expect(redactString(`${foreign}; own: 555-123-4567; neighbour: 555-987-6543`, subject))
      .toBe(`${expected}; own: [redacted]; neighbour: 555-987-6543`);
  },
);
it('finishes pathological parenthesis redaction within two seconds', () => {
  const subject = { ...bag, emails: [], phones: new Set(['5551234567']) };
  const input = '(00 '.repeat(20000) + '5551234567' + ')'.repeat(20000) + '; neighbour: 555-987-6543';
  const started = performance.now();
  const output = redactString(input, subject);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(output).toBe('([redacted]' + ')'.repeat(20000) + '; neighbour: 555-987-6543');
});
it('merges both overlapping phone tails while preserving a neighbouring number', () => {
  const subject = { ...bag, emails: [], phones: new Set(['4156283471', '6283471962']) };
  expect(redactString('415 628 3471 962; neighbour: 415-628-3472', subject))
    .toBe('[redacted]; neighbour: 415-628-3472');
});
it.each([
  ['442079460958', '+ 44 (0) 20 7946 0958; + 44 (0) 20 7946 0959', '+ [redacted]; + 44 (0) 20 7946 0959'],
  ['819012345678', '電話+ 81 90 1234 5678; 電話+ 81 90 1234 5679', '電話+ [redacted]; 電話+ 81 90 1234 5679'],
  ['5551234567', '+ 1 555 987 6543 555-123-4567', '+ 1 555 987 6543 [redacted]'],
  ['5551234567', '+\n44 555 123 4567', '+\n44 [redacted]'],
  ['5551234567', '%2B\r\n44 555 123 4567', '%2B\r\n44 [redacted]'],
])('redacts only subject spans around spaced prefixes: %s in %s', (phone, input, output) => {
  const subject = { ...bag, emails: [], phones: new Set([phone]) };
  expect(valueMentionsSubject(input, [], subject.phones)).toBe(true);
  expect(redactString(input, subject)).toBe(output);
});
