/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dsarIndexDefinitions, dsarIndexNames, verifyDsarIndexes } from './dsar-index-validity.mjs';

const migrationsDir = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const definitions = dsarIndexDefinitions(migrationsDir);

test('checks every committed DSAR index, including ordinary and expression indexes', () => {
  const names = dsarIndexNames(migrationsDir);
  assert.ok(names.length > 60);
  assert.ok(names.includes('AuditLog_actorId_idx'));
  assert.ok(names.includes('SessionSignup_clerkUserId_idx'));
  assert.ok(names.includes('EventReview_registrationId_idx'));
  assert.ok(names.includes('CrmContact_phone_digits_idx'));
  assert.ok(!names.some((name) => name.endsWith('_international_idx')));
  assert.ok(names.includes('CrmContact_email_lower_idx'));
  assert.ok(names.includes('DataSubjectRequest_activeErasureKey_key'));
});

for (const invalid of [[], [{ name: 'CrmContact_email_lower_idx' }]]) {
  test(`index validity check ${invalid.length ? 'rejects invalid indexes' : 'accepts valid indexes'}`, async () => {
    const calls = [];
    class Client {
      async connect() { calls.push('connect'); }
      async query(sql, params) {
        assert.match(sql, /i.indisvalid AS valid/);
        assert.match(sql, /n.nspname = \$2/);
        assert.ok(params[0].includes('CrmContact_email_lower_idx'));
        assert.equal(params[1], 'tenant');
        return { rows: params[0].map((name) => ({ name, definition: definitions.get(name), ready: true, valid: !invalid.some((row) => row.name === name) })) };
      }
      async end() { calls.push('end'); }
    }
    const result = verifyDsarIndexes(`${fixtureUrl.href}?schema=tenant`, migrationsDir, { Client });
    if (invalid.length) await assert.rejects(result, /Invalid DSAR indexes: CrmContact_email_lower_idx/);
    else await result;
    assert.deepEqual(calls, ['connect', 'end']);
  });
}

test('catalog failures fail closed, redact credentials, and close the connection', async () => {
  let ended = false;
  const url = fixtureUrl.href;
  class Client {
    async connect() {}
    async query() { throw new Error(`cannot query ${url}`); }
    async end() { ended = true; }
  }
  await assert.rejects(verifyDsarIndexes(url, migrationsDir, { Client }), (error) => {
    assert.doesNotMatch(error.message, /unit-password/);
    assert.match(error.message, /DSAR index verification failed/);
    return true;
  });
  assert.equal(ended, true);
});

for (const missingAll of [false, true]) {
  test(`rejects ${missingAll ? 'all' : 'one'} missing expected DSAR indexes`, async () => {
    const missing = 'CrmContact_email_lower_idx';
    class Client {
      async connect() {}
      async query(sql, [names]) {
        const present = missingAll ? [] : names.filter((name) => name !== missing);
        // PostgreSQL returns no invalid rows even when an expected index is absent.
        return { rows: sql.includes('NOT i.indisvalid') ? [] : present.map((name) => ({ name, definition: definitions.get(name), ready: true, valid: true })) };
      }
      async end() {}
    }
    await assert.rejects(
      verifyDsarIndexes(fixtureUrl.href, migrationsDir, { Client }),
      /Missing DSAR indexes: .*CrmContact_email_lower_idx/,
    );
  });
}

for (const missing of [true, false]) {
  test(`rejects ${missing ? 'missing' : 'invalid'} coverage selector indexes`, async () => {
    const broken = ['AttendeeConsent_clerkUserId_idx', 'SessionReview_registrationId_idx', 'CrmContact_phone_digits_idx'];
    class Client {
      async connect() {}
      async query(sql, [names]) {
        return { rows: names.filter((name) => !missing || !broken.includes(name)).map((name) => ({ name, definition: definitions.get(name), ready: true, valid: !broken.includes(name) })) };
      }
      async end() {}
    }
    await assert.rejects(verifyDsarIndexes(fixtureUrl.href, migrationsDir, { Client }), (error) => {
      assert.match(error.message, missing ? /Missing DSAR indexes/ : /Invalid DSAR indexes/);
      for (const name of broken) assert.ok(error.message.includes(name), name);
      return true;
    });
  });
}

// Small independent SQL fixtures exercise PostgreSQL's deparser spelling.
const receiptSql = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "receipt_idx" ON "AuditLog"
  USING GIN ((regexp_split_to_array(lower("diff"::text COLLATE "C"), '[^a-z]+') || ARRAY['x']))
  WHERE "action" IN ('data_subject.erasure', 'data_subject.export');`;
const catalogReceipt = `CREATE INDEX receipt_idx ON public."AuditLog" USING gin
  ((regexp_split_to_array(lower((diff)::text COLLATE "C"), '[^a-z]+'::text) || ARRAY['x'::text]))
  WHERE (action = ANY (ARRAY['data_subject.erasure'::text, 'data_subject.export'::text]))`;

async function withReceiptMigration(run, sql = receiptSql) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsar-index-test-'));
  const migration = path.join(dir, '20261129000000_dsar_fixture');
  fs.mkdirSync(migration);
  fs.writeFileSync(path.join(migration, 'migration.sql'), sql);
  try { await run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function catalogClient(definition, valid = true) {
  return class Client {
    async connect() {}
    async query() { return { rows: [{ name: 'receipt_idx', ready: true, valid, definition }] }; }
    async end() {}
  };
}

const fixtureUrl = new URL('postgresql://localhost/unit');
fixtureUrl.username = 'unit';
fixtureUrl.password = ['unit', 'password'].join('-');

test('checks the last migration index when the file ends without a semicolon', async () => {
  const sql = receiptSql.slice(0, -1);
  await withReceiptMigration(async dir => {
    assert.equal(dsarIndexDefinitions(dir).get('receipt_idx'), sql);
    await assert.rejects(
      verifyDsarIndexes(fixtureUrl.href, dir, { Client: catalogClient(catalogReceipt, false) }),
      /Invalid DSAR indexes: receipt_idx/,
    );
  }, sql);
});

test('matches a quoted keyword schema by its exact PostgreSQL identifier', async () => {
  const url = new URL(fixtureUrl);
  url.searchParams.set('schema', 'where');
  await withReceiptMigration(async dir => {
    const check = schema => verifyDsarIndexes(url.href, dir, {
      Client: catalogClient(catalogReceipt.replace('public.', schema + '.')),
    });
    await check('"where"');
    await assert.rejects(check('"Where"'), /DSAR index definition mismatch: receipt_idx/);
  });
});

for (const [label, definition] of [
  ['PostgreSQL deparser casts, grouping and ANY predicate', catalogReceipt],
  ['extra whitespace and equivalent identifier quoting', catalogReceipt.replace('receipt_idx', '"receipt_idx"').replace('action = ANY', '"action"  =\n any').replace('lower(', '"lower" (')],
]) {
  test(`accepts matching definition with ${label}`, async () => {
    await withReceiptMigration(dir => verifyDsarIndexes(fixtureUrl.href, dir, { Client: catalogClient(definition) }));
  });
}

for (const [label, definition] of [
  ['old unconditional receipt index', catalogReceipt.split('WHERE')[0]],
  ['changed expression', catalogReceipt.replace('[^a-z]+', '[^a-z0-9]+')],
  ['changed predicate', catalogReceipt.replace('data_subject.export', 'ordinary.update')],
  ['changed literal whitespace', catalogReceipt.replace("'x'", "'x '")],
  ['changed collation placement', catalogReceipt.replace('lower((diff)::text COLLATE "C")', '(lower((diff)::text) COLLATE "C")')],
  ['changed identifier case', catalogReceipt.replace('diff', '"Diff"')],
  ['changed table', catalogReceipt.replace('"AuditLog"', '"DomainEvent"')],
  ['changed schema', catalogReceipt.replace('public.', 'other.')],
  ['changed access method', catalogReceipt.replace('USING gin', 'USING btree')],
  ['changed uniqueness', catalogReceipt.replace('CREATE INDEX', 'CREATE UNIQUE INDEX')],
  ['quoted function named any instead of ANY operator', catalogReceipt.replace('ANY (', '"any" (')],
]) {
  test(`rejects wrong definition: ${label}`, async () => {
    await withReceiptMigration(async dir => {
      await assert.rejects(verifyDsarIndexes(fixtureUrl.href, dir, { Client: catalogClient(definition) }), error => {
        assert.match(error.message, /DSAR index definition mismatch: receipt_idx/);
        assert.doesNotMatch(error.message, /ordinary.update|CREATE INDEX|data_subject.export|\[\^a-z/);
        return true;
      });
    });
  });
}

test('catalog error payloads never disclose SQL or row data', async () => {
  await withReceiptMigration(async dir => {
    class Client {
      async connect() {}
      async query() { throw new Error('private-row-value and SQL'); }
      async end() {}
    }
    await assert.rejects(verifyDsarIndexes(fixtureUrl.href, dir, { Client }), error => {
      assert.match(error.message, /DSAR index verification failed/);
      assert.doesNotMatch(error.message, /private-row-value|SQL/);
      return true;
    });
  });
});

for (const state of ['invalid', 'wrong definition']) {
  test(`production apply stops after deploy on ${state} with zero schema drift`, async () => {
    const { applyProductionMigrations } = await import('./apply-production-migrations.mjs');
    const order = [];
    const broken = 'AuditLog_dsar_receipt_tokens_idx';
    class Client {
      async connect() { order.push('catalog'); }
      async query(sql, [names]) {
        return { rows: names.map(name => ({
          name,
          ready: true,
          valid: state !== 'invalid' || name !== broken,
          definition: name === broken && state === 'wrong definition'
            ? definitions.get(name).split(' WHERE ')[0] : definitions.get(name),
        })) };
      }
      async end() { order.push('close'); }
    }
    await assert.rejects(applyProductionMigrations({
      databaseUrl: fixtureUrl.href.replace('localhost', 'ep-synthetic.neon.tech'),
      allowNonProductionHost: true,
      renameLedger: async () => [],
      readDiff: async () => { order.push('diff'); return { stdout: '', stderr: '', code: 0 }; },
      runCommand: async () => { order.push('deploy'); return { stdout: '', stderr: '', code: 0 }; },
      verifyIndexes: (url, dir) => verifyDsarIndexes(url, dir, { Client }),
    }), state === 'invalid' ? /Invalid DSAR indexes: AuditLog_dsar_receipt_tokens_idx/ : /DSAR index definition mismatch: AuditLog_dsar_receipt_tokens_idx/);
    assert.deepEqual(order, ['diff', 'deploy', 'catalog', 'close']);
  });
}

test('command line fails closed without a database URL', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./dsar-index-validity.mjs', import.meta.url))], {
    env: { ...process.env, DATABASE_URL: '' }, encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DSAR index verification failed/);
});
