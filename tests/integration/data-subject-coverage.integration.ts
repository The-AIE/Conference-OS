/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Real PostgreSQL regression for indexed coverage discovery. Requires a migrated
 * disposable database named dsar_coverage_proof on 127.0.0.1. Run from repo root:
 * DATABASE_URL=<local proof URL> npx tsx tests/integration/data-subject-coverage.integration.ts
 * Refuses other targets; creates and removes only synthetic fix4-* receipts.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PrismaClient } from '../../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { harvestSubjectCoverage, subjectCoverageContext } from '../../src/lib/data-subject-rights/coverage';
import { COVERAGE_MODELS } from '../../src/lib/data-subject-rights/coverage-models';
import { EMAIL_COLUMNS, findReceiptIds } from '../../src/lib/data-subject-rights/email-lookup';
import { findIdsByPhone, phoneValueMatches, PHONE_COLUMNS } from '../../src/lib/data-subject-rights/phone-lookup';
import { verifyDsarIndexes } from '../../scripts/dsar-index-validity.mjs';
import { proofTarget, runProof } from './data-subject-proof-helpers';
const url = process.env.DATABASE_URL ?? '';
proofTarget(url);
process.env.DATA_SUBJECT_ERASURE_KEY = 'a'.repeat(64);
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }) });
const sql = new pg.Client({ connectionString: url });
const email = 'synthetic-ada@example.invalid';
async function main() {
  await sql.connect();
  // Validate the live catalog after the entire migration history, not historical
  // CREATE statements which might be undone by a subsequent DROP INDEX.
  const indexes = await sql.query<{ table: string; expressions: string[] }>(`
    SELECT t.relname AS table, ARRAY(SELECT pg_get_indexdef(i.indexrelid, n, true)
      FROM generate_series(1, i.indnkeyatts) n) AS expressions
    FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = t.relnamespace
    WHERE ns.nspname = 'public' AND i.indisvalid AND i.indpred IS NULL`);
  const leading = (table: string, expression: string) => indexes.rows.some(row =>
    row.table === table && row.expressions[0]?.replace(/::text/g, '') === expression);
  const missingIndexes: string[] = [];
  // VirtualRegistration is a primary model, outside COVERAGE_MODELS, but its
  // registration-parent discovery needs the same leading index (#556).
  const parentLookups = [
    ['BroadcastRecipient', 'registrationId'],
    ['EulaAcceptance', 'acceptedByClerkId'],
    ['VirtualRegistration', 'registrationId'],
  ] as const;
  for (const spec of COVERAGE_MODELS.filter(s => s.ownership === 'owned')) {
    for (const field of [...(spec.id ?? []).map(([field]) => field), ...(spec.actor ? ['actorId'] : [])]) {
      if (!leading(spec.model, /[A-Z]/.test(field) ? `"${field}"` : field)) {
        missingIndexes.push(`${spec.model}.${field} needs a live leading index`);
      }
    }
  }
  for (const [table, columns] of Object.entries(EMAIL_COLUMNS)) for (const column of columns) {
    const field = /[A-Z]/.test(column) ? `"${column}"` : column;
    if (!leading(table, `lower(${field})`)) missingIndexes.push(`${table}.${column} needs a live email index`);
  }
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) for (const column of columns) {
    const field = /[A-Z]/.test(column) ? `"${column}"` : column;
    if (!leading(table, `regexp_replace(${field}, '[^0-9]', '', 'g')`)) missingIndexes.push(`${table}.${column} needs a live phone index`);
  }
  if (!leading('VirtualRegistration', '"registrationId"')) {
    missingIndexes.push('VirtualRegistration.registrationId needs a live leading index');
  }
  assert.deepEqual(missingIndexes, [], `Missing DSAR lookup indexes:\n${missingIndexes.join('\n')}`);
  await verifyDsarIndexes(url, 'prisma/migrations');
  await sql.query('SET enable_seqscan = off');
  await sql.query('SET plan_cache_mode = force_generic_plan');
  for (const [table, field] of parentLookups) {
    // The IN predicate matches erasure/export discovery by owned parent IDs.
    // Identifiers come only from the fixed list above; values stay bound.
    await sql.query(`PREPARE parent_lookup (text[]) AS SELECT id FROM "${table}" WHERE "${field}" = ANY($1)`);
    const plan = await sql.query("EXPLAIN (FORMAT JSON) EXECUTE parent_lookup (ARRAY['synthetic-parent']::text[])");
    await sql.query('DEALLOCATE parent_lookup');
    assert.match(JSON.stringify(plan.rows), new RegExp(`${table}_${field}_idx`));
  }
  for (const table of ['AuditLog', 'DomainEvent'] as const) {
    await findReceiptIds({ $queryRaw: async (query: { text: string; values: unknown[] }) => {
      await sql.query(`PREPARE receipt_lookup (text, text[]) AS ${query.text}`);
      const plan = await sql.query("EXPLAIN (FORMAT JSON) EXECUTE receipt_lookup ('synthetic-ada@example.invalid', ARRAY['', 'n']::text[])");
      await sql.query('DEALLOCATE receipt_lookup');
      assert.match(JSON.stringify(plan.rows), new RegExp(`${table}_dsar_receipt_tokens_idx`));
      return [];
    } }, table, email);
  }
  for (const [table, columns] of Object.entries(PHONE_COLUMNS)) {
    for (const phone of ['0044 20 7946 0958', '5551234567', '15551234567']) await findIdsByPhone({ $queryRaw: async (query: { text: string; values: unknown[] }) => {
      const plan = await sql.query(`EXPLAIN (FORMAT JSON) ${query.text}`, query.values);
      assert.match(JSON.stringify(plan.rows), new RegExp(`${table}_${columns[0]}_digits_idx`));
      return [];
    } }, table as keyof typeof PHONE_COLUMNS, columns[0], [phone]);
  }
  const phoneForms = ['+44 20 7946 0958', '0044 20 7946 0958', '0000 44 20 7946 0958', '000000442079460958', '00 00 44 20 7946 0958', '0 0 0 0 44 20 7946 0958', '00 000044 20 7946 0958', '0 00044 20 7946 0958'];
  for (const [index, phone] of [...phoneForms, '000000442079460959'].entries()) {
    await db.commPreference.create({ data: { id: `fix4-phone-${index}`, email: `phone-${index}@example.invalid`, phone, channel: 'sms', category: 'transactional' } });
  }
  for (const phone of phoneForms) {
    assert.deepEqual((await findIdsByPhone(db, 'CommPreference', 'phone', [phone]))?.sort(), phoneForms.map((_, index) => `fix4-phone-${index}`));
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email, phones: [phone] }),
      { models: COVERAGE_MODELS.filter(s => s.model === 'CommPreference') });
    assert.deepEqual(found.idsByDelegate.commPreference.sort(), phoneForms.map((_, index) => `fix4-phone-${index}`));
  }
  const nanpForms = [
    '5551234567', '555-123-4567', '(555) 123-4567', '+1 555 123 4567', '+15551234567',
    '1-555-123-4567', '1 555 123 4567', '1 (555) 123-4567', '%2B15551234567',
    '%2b15551234567', '%2B000015551234567', '0015551234567', '000015551234567', '005551234567',
  ];
  const nonNanpForms = ['+44 555 123 4567', '+2 555 123 4567', '215551234567',
    '+11 555 123 4567', '155512345678', '5551234568', '%2B445551234567'];
  for (const [index, phone] of [...nanpForms, ...nonNanpForms].entries()) {
    await db.commPreference.create({ data: { id: `fix4-phone-nanp-${index}`, email: `nanp-${index}@example.invalid`, phone, channel: 'sms', category: 'transactional' } });
  }
  for (const [subjectIndex, phone] of nanpForms.entries()) {
    // National inputs and explicit +1 subjects select both forms. Bare/00
    // eleven-digit subjects select only stored eleven-digit canonical values.
    const expands = [0, 1, 2, 3, 4, 8, 9, 13].includes(subjectIndex);
    const expectedNanpIds = nanpForms.flatMap((_, index) =>
      expands || ![0, 1, 2, 13].includes(index) ? [`fix4-phone-nanp-${index}`] : []).sort();
    assert.deepEqual((await findIdsByPhone(db, 'CommPreference', 'phone', [phone]))?.sort(), expectedNanpIds, phone);
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email, phones: [phone] }),
      { models: COVERAGE_MODELS.filter(s => s.model === 'CommPreference') });
    assert.deepEqual(found.idsByDelegate.commPreference.sort(), expectedNanpIds, phone);
  }
  // A stripped national variant must remain canonical, or SQL can select a
  // row that the ownership recheck rejects (and abort the whole discovery).
  const fixedPointPhones = ['+10055512345', '0055512345', '55512345'];
  for (const [index, phone] of fixedPointPhones.entries()) {
    await db.commPreference.create({ data: { id: `fix4-phone-fixed-${index}`, email: `fixed-${index}@example.invalid`, phone, channel: 'sms', category: 'transactional' } });
  }
  for (const phone of ['+10055512345', '%2B10055512345']) {
    assert.deepEqual(await findIdsByPhone(db, 'CommPreference', 'phone', [phone]), ['fix4-phone-fixed-0']);
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email, phones: [phone] }),
      { models: COVERAGE_MODELS.filter(s => s.model === 'CommPreference') });
    assert.deepEqual(found.idsByDelegate.commPreference, ['fix4-phone-fixed-0']);
    assert.deepEqual(fixedPointPhones.map(stored => phoneValueMatches(stored, [phone])), [true, false, false]);
  }
  for (const phone of ['13812345678', '3812345678']) {
    await db.commPreference.create({ data: { id: `fix4-phone-direction-${phone}`, email: `direction-${phone}@example.invalid`, phone, channel: 'sms', category: 'transactional' } });
  }
  assert.deepEqual(await findIdsByPhone(db, 'CommPreference', 'phone', ['13812345678']), ['fix4-phone-direction-13812345678']);
  const direction = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email, phones: ['13812345678'] }),
    { models: COVERAGE_MODELS.filter(s => s.model === 'CommPreference') });
  assert.deepEqual(direction.idsByDelegate.commPreference, ['fix4-phone-direction-13812345678']);
  assert.deepEqual(await findIdsByPhone(db, 'CommPreference', 'phone', ['215551234567']), [`fix4-phone-nanp-${nanpForms.length + 2}`]);
  // Explicit ASCII whitespace must have the same meaning in JS and PostgreSQL,
  // including when the database uses a non-C locale. NBSP/BOM retain the 2.
  const whitespacePhones = [' ', '\t', '\n', '\r', '\f', '\v', '\u00a0', '\ufeff', '\u2003'].flatMap((prefix) =>
    ['%2B', '%2b'].map((plus) => `${prefix}${plus}442033334444`));
  for (const [index, phone] of whitespacePhones.entries()) {
    await db.commPreference.create({ data: { id: `fix4-phone-whitespace-${index}`, email: `whitespace-${index}@example.invalid`, phone, channel: 'sms', category: 'transactional' } });
  }
  for (const phone of ['+442033334444', '2442033334444', ...whitespacePhones]) {
    const asciiSubject = phone === '+442033334444' || whitespacePhones.slice(0, 12).includes(phone);
    const expected = whitespacePhones.flatMap((_, index) =>
      (index < 12) === asciiSubject ? [`fix4-phone-whitespace-${index}`] : []).sort();
    assert.deepEqual((await findIdsByPhone(db, 'CommPreference', 'phone', [phone]))?.sort(), expected, JSON.stringify(phone));
    assert.deepEqual(whitespacePhones.flatMap((stored, index) =>
      phoneValueMatches(stored, [phone]) ? [`fix4-phone-whitespace-${index}`] : []).sort(), expected, JSON.stringify(phone));
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email, phones: [phone] }),
      { models: COVERAGE_MODELS.filter(s => s.model === 'CommPreference') });
    assert.deepEqual(found.idsByDelegate.commPreference.sort(), expected, JSON.stringify(phone));
  }
  const cases = [email, `Contact ${email}.`, `\n${email}`, `\t${email}`, `\u0001${email}`, `\n\t${email}`, `请联系${email}获取`, `連絡先${email}です`, { [email]: 'identity in key' }];
  for (let i = 0; i < cases.length; i++) {
    await db.auditLog.create({ data: { id: `fix4-audit-${i}`, actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.export', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { nested: [cases[i]!] } } });
    await db.domainEvent.create({ data: { id: `fix4-domain-${i}`, actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.export', payload: { nested: [cases[i]!] } } });
  }
  for (const [id, value] of [['neighbor', 'grace@example.invalid'], ['token-collision', 'synthetic ada example invalid']] as const) {
    await db.auditLog.create({ data: { id: `fix4-${id}`, actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.export', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { email: value } } });
  }
  // Receipt and ordinary writes must tolerate tokens above GIN's entry limit.
  // Distinct hashes resist index compression; repeated 'a' can hide the GIN limit.
  const longToken = Array.from({ length: 157 }, (_, n) => createHash('sha256').update(String(n)).digest('hex')).join('').slice(0, 10000);
  await db.auditLog.create({ data: { id: 'fix4-long-audit', actorType: 'SYSTEM', actorId: 'staff', action: 'ordinary.update', entityType: 'Synthetic', entityId: 'synthetic', diff: { longToken } } });
  await db.domainEvent.create({ data: { id: 'fix4-long-domain', actorType: 'SYSTEM', actorId: 'staff', name: 'ordinary.update', payload: { longToken } } });
  assert.deepEqual((await db.auditLog.findUniqueOrThrow({ where: { id: 'fix4-long-audit' } })).diff, { longToken });
  assert.deepEqual((await db.domainEvent.findUniqueOrThrow({ where: { id: 'fix4-long-domain' } })).payload, { longToken });
  await db.auditLog.create({ data: { id: 'fix4-long-receipt-audit', actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.export', entityType: 'Synthetic', entityId: 'synthetic', ip: longToken, diff: { longToken } } });
  await db.domainEvent.create({ data: { id: 'fix4-long-receipt-domain', actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.export', payload: { longToken } } });
  assert.deepEqual((await db.auditLog.findUniqueOrThrow({ where: { id: 'fix4-long-receipt-audit' } })).diff, { longToken });
  assert.deepEqual((await db.domainEvent.findUniqueOrThrow({ where: { id: 'fix4-long-receipt-domain' } })).payload, { longToken });
  const before = await db.auditLog.findMany({ orderBy: { id: 'asc' } });
  const models = COVERAGE_MODELS.filter(s => ['AuditLog', 'DomainEvent'].includes(s.model));
  const harvest = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email }), { models });
  assert.equal(harvest.idsByDelegate.auditLog.length, cases.length, JSON.stringify(harvest));
  assert.equal(harvest.idsByDelegate.domainEvent.length, cases.length, JSON.stringify(harvest));
  assert.deepEqual(await db.auditLog.findMany({ orderBy: { id: 'asc' } }), before);
  // Stored long local parts remain eligible for either request and writable in
  // both receipt indexes. Include uppercase I to exercise ASCII case folding.
  const longEmail = `${'a'.repeat(65)}@example.com`;
  for (const [index, receiptEmail] of [longEmail, 'INDIGO@EXAMPLE.INVALID'].entries()) {
    for (const action of ['data_subject.erasure', 'data_subject.export']) {
      const id = `fix4-address-${index}-${action}`;
      await db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: 'staff', action, entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { email: receiptEmail } } });
      await db.domainEvent.create({ data: { id, actorType: 'SYSTEM', actorId: 'staff', name: action, payload: { email: receiptEmail } } });
      assert.deepEqual((await db.auditLog.findUniqueOrThrow({ where: { id } })).diff, { email: receiptEmail });
      assert.deepEqual((await db.domainEvent.findUniqueOrThrow({ where: { id } })).payload, { email: receiptEmail });
    }
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: receiptEmail.toLowerCase() }), { models });
    const expected = ['data_subject.erasure', 'data_subject.export'].map(action => `fix4-address-${index}-${action}`).sort();
    assert.deepEqual(found.idsByDelegate.auditLog.sort(), expected);
    assert.deepEqual(found.idsByDelegate.domainEvent.sort(), expected);
  }
  // A JSON escape must not push a valid 254-byte mailbox over the token cap.
  // Include literal escape-looking mailbox prefixes: splitting escaped text
  // must not sacrifice literal matches while recovering control-prefixed ones.
  for (const [caseIndex, local] of ['a'.repeat(250), 'u0001' + 'a'.repeat(245), 'n' + 'a'.repeat(249)].entries()) {
    const cappedEmail = `${local}@b.c`;
    assert.equal(Buffer.byteLength(cappedEmail), 254);
    const values = [cappedEmail, ...Array.from({ length: 31 }, (_, code) => String.fromCharCode(code + 1) + cappedEmail), `\\${cappedEmail}`];
    for (const [index, value] of values.entries()) {
      const id = `fix4-cap-${caseIndex}-${index}`;
      await db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.erasure', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { nested: [value], [value]: 'key' } } });
      await db.domainEvent.create({ data: { id, actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.erasure', payload: { nested: [value], [value]: 'key' } } });
    }
    const found = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: cappedEmail }), { models });
    const expected = values.map((_, index) => `fix4-cap-${caseIndex}-${index}`).sort();
    assert.deepEqual(found.idsByDelegate.auditLog.sort(), expected);
    assert.deepEqual(found.idsByDelegate.domainEvent.sort(), expected);
  }
  const unicodeEmail = '值@例.中国';
  await db.domainEvent.create({ data: { id: 'fix4-unicode', actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.export', payload: { note: `请联系${unicodeEmail}。` } } });
  const unicodeHarvest = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: unicodeEmail }), { models });
  assert.deepEqual(unicodeHarvest.idsByDelegate.domainEvent, ['fix4-unicode']);
  console.log(`PASS head=${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}: directional NANP national/explicit-+1/encoded-plus and repeated-00 discovery, bare 11-digit isolation; ASCII whitespace and NBSP/U+FEFF/U+2003 encoded-plus JS/SQL parity; 32 index plans (three parent lookups and receipt lookups use generic plans; receipts use partial GIN); receipt and ordinary 10KB token writes; 65-byte local-part erasure/export receipt writes and ASCII-I lookup; 254-byte mailboxes with all JSON control escapes and literal escape prefixes; all selector indexes survive replay; nested/key/control-character and Unicode receipts; neighbor and token-collision exclusion; stored rows unchanged.`);
}
runProof(main, [
  () => db.commPreference.deleteMany({ where: { id: { startsWith: 'fix4-phone-' } } }),
  () => db.auditLog.deleteMany({ where: { id: { startsWith: 'fix4-' } } }),
  () => db.domainEvent.deleteMany({ where: { id: { startsWith: 'fix4-' } } }),
], [() => db.$disconnect(), () => sql.end()])
  .catch(e => { console.error(e); process.exitCode = 1; });
