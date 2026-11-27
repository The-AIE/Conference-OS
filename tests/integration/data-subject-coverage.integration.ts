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
import { PrismaClient } from '../../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { harvestSubjectCoverage, subjectCoverageContext } from '../../src/lib/data-subject-rights/coverage';
import { COVERAGE_MODELS } from '../../src/lib/data-subject-rights/coverage-models';
import { findReceiptIds } from '../../src/lib/data-subject-rights/email-lookup';
import { findIdsByPhone, PHONE_COLUMNS } from '../../src/lib/data-subject-rights/phone-lookup';
import { verifyDsarIndexes } from '../../scripts/dsar-index-validity.mjs';
const url = process.env.DATABASE_URL ?? '';
const target = new URL(url);
assert.equal(target.hostname, '127.0.0.1', 'Use disposable loopback PostgreSQL');
assert.equal(target.pathname, '/dsar_coverage_proof', 'Use the dedicated proof database');
process.env.DATA_SUBJECT_ERASURE_KEY = 'a'.repeat(64);
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }) });
const sql = new pg.Client({ connectionString: url });
const email = 'synthetic-ada@example.invalid';
async function main() {
  await sql.connect();
  await verifyDsarIndexes(url, 'prisma/migrations');
  await sql.query('SET enable_seqscan = off');
  await sql.query('SET plan_cache_mode = force_generic_plan');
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
    await findIdsByPhone({ $queryRaw: async (query: { text: string; values: unknown[] }) => {
      const plan = await sql.query(`EXPLAIN (FORMAT JSON) ${query.text}`, query.values);
      assert.match(JSON.stringify(plan.rows), new RegExp(`${table}_${columns[0]}_digits_idx`));
      return [];
    } }, table as keyof typeof PHONE_COLUMNS, columns[0], ['0044 20 7946 0958']);
  }
  const cases = [email, `Contact ${email}.`, `\n${email}`, `\t${email}`, `\u0001${email}`, `\n\t${email}`, { [email]: 'identity in key' }];
  for (let i = 0; i < cases.length; i++) {
    await db.auditLog.create({ data: { id: `fix4-audit-${i}`, actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.export', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { nested: [cases[i]!] } } });
    await db.domainEvent.create({ data: { id: `fix4-domain-${i}`, actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.export', payload: { nested: [cases[i]!] } } });
  }
  for (const [id, value] of [['neighbor', 'grace@example.invalid'], ['token-collision', 'synthetic ada example invalid'], ['unicode-prefix', `é${email}`], ['unicode-suffix', `${email}𐐀`]] as const) {
    await db.auditLog.create({ data: { id: `fix4-${id}`, actorType: 'SYSTEM', actorId: 'staff', action: 'data_subject.export', entityType: 'DataSubjectRequest', entityId: 'synthetic', diff: { email: value } } });
  }
  // Ordinary writes must bypass receipt tokenization, including tokens above GIN's item limit.
  const longToken = 'a'.repeat(10000);
  await db.auditLog.create({ data: { id: 'fix4-long-audit', actorType: 'SYSTEM', actorId: 'staff', action: 'ordinary.update', entityType: 'Synthetic', entityId: 'synthetic', diff: { longToken } } });
  await db.domainEvent.create({ data: { id: 'fix4-long-domain', actorType: 'SYSTEM', actorId: 'staff', name: 'ordinary.update', payload: { longToken } } });
  assert.deepEqual((await db.auditLog.findUniqueOrThrow({ where: { id: 'fix4-long-audit' } })).diff, { longToken });
  assert.deepEqual((await db.domainEvent.findUniqueOrThrow({ where: { id: 'fix4-long-domain' } })).payload, { longToken });
  const before = await db.auditLog.findMany({ orderBy: { id: 'asc' } });
  const models = COVERAGE_MODELS.filter(s => ['AuditLog', 'DomainEvent'].includes(s.model));
  const harvest = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: email }), { models });
  assert.equal(harvest.idsByDelegate.auditLog.length, cases.length, JSON.stringify(harvest));
  assert.equal(harvest.idsByDelegate.domainEvent.length, cases.length, JSON.stringify(harvest));
  assert.deepEqual(await db.auditLog.findMany({ orderBy: { id: 'asc' } }), before);
  const unicodeEmail = '值@例.中国';
  await db.domainEvent.create({ data: { id: 'fix4-unicode', actorType: 'SYSTEM', actorId: 'staff', name: 'data_subject.export', payload: { note: `请联系 ${unicodeEmail}。` } } });
  const unicodeHarvest = await harvestSubjectCoverage(db, subjectCoverageContext({ subjectEmail: unicodeEmail }), { models });
  assert.deepEqual(unicodeHarvest.idsByDelegate.domainEvent, ['fix4-unicode']);
  console.log('PASS: 11 index plans (receipt generic plans use partial GIN); ordinary 10KB token writes; nested/key/control-character and Unicode receipts; neighbor and token-collision exclusion; stored rows unchanged.');
}
main().finally(async () => {
  await db.auditLog.deleteMany({ where: { id: { startsWith: 'fix4-' } } });
  await db.domainEvent.deleteMany({ where: { id: { startsWith: 'fix4-' } } });
  await db.$disconnect(); await sql.end();
}).catch(e => { console.error(e); process.exitCode = 1; });
