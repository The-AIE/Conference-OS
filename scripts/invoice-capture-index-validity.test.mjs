/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import '../tests/fixtures/operator-identifiers.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { dsarIndexDefinitions, verifyDsarIndexes } from './dsar-index-validity.mjs';
import { applyProductionMigrations } from './apply-production-migrations.mjs';

const migrations = resolve('prisma/migrations');
const name = 'AuditLog_invoice_capture_orderId_idx';
const catalog = `CREATE INDEX "${name}" ON public."AuditLog" USING btree ((diff #> '{orderId}'::text[])) WHERE (action = 'invoice.capture'::text)`;
const url = new URL('postgresql://localhost/unit');
const definitions = dsarIndexDefinitions(migrations);
function clientFor(overrides, missing = false) {
  return class Client {
    async connect() {}
    async query(sql, [names]) {
      assert.match(sql, /i.indisready AS ready/);
      return { rows: names.filter(n => !missing || n !== name).map(n => ({
        name: n, valid: true, ready: true, definition: n === name ? catalog : definitions.get(n),
        ...(n === name ? overrides : {}),
      })) };
    }
    async end() {}
  };
}

test('enrolls the exact invoice capture migration in production verification', () => {
  assert.ok(definitions.has(name));
});
test('accepts PostgreSQL JSON path text-array cast without changing the expression', async () => {
  await assert.doesNotReject(verifyDsarIndexes(url.href, migrations, { Client: clientFor({}) }));
});
for (const [label, changes, missing, message] of [
  ['missing', {}, true, 'Missing DSAR indexes'],
  ['invalid', { valid: false }, false, 'Invalid DSAR indexes'],
  ['not ready', { ready: false }, false, 'Invalid DSAR indexes'],
  ['unknown readiness', { ready: undefined }, false, 'Invalid DSAR indexes'],
  ['non-boolean readiness', { ready: 'true' }, false, 'Invalid DSAR indexes'],
  ...[
    ['text extraction', catalog.replace('#>', '#>>')],
    ['different operator', catalog.replace('#>', '||')],
    ['different path', catalog.replace('{orderId}', '{otherOrderId}')],
    ['path case', catalog.replace('{orderId}', '{orderid}')],
    ['path whitespace', catalog.replace('{orderId}', '{orderId }')],
    ['different column', catalog.replace('diff #>', 'other #>')],
    ['scalar cast', catalog.replace('::text[]', '::jsonb')],
    ['scalar text cast', catalog.replace('::text[]', '::text')],
    ['array dimensions', catalog.replace('::text[]', '::text[][]')],
    ['different predicate', catalog.replace('invoice.capture', 'invoice.capture_review')],
    ['unconditional', catalog.split(' WHERE ')[0]],
    ['different table', catalog.replace('"AuditLog"', '"DomainEvent"')],
    ['different schema', catalog.replace('public.', 'other.')],
    ['additional key', catalog.replace(')) WHERE', '), action) WHERE')],
    ['unique', catalog.replace('CREATE INDEX', 'CREATE UNIQUE INDEX')],
  ].map(([label, definition]) => [label, { definition }, false, 'DSAR index definition mismatch']),
]) {
  test(`invoice capture production verification rejects ${label} after deploy`, async () => {
    const order = [];
    await assert.rejects(applyProductionMigrations({
      databaseUrl: url.href.replace('localhost', 'ep-synthetic.neon.tech'),
      allowNonProductionHost: true,
      renameLedger: async () => [],
      readDiff: async () => { order.push('diff'); return { stdout: '', stderr: '', code: 0 }; },
      runCommand: async () => { order.push('deploy'); return { stdout: '', stderr: '', code: 0 }; },
      verifyIndexes: (_url, dir) => {
        order.push('verify');
        return verifyDsarIndexes(url.href, dir, { Client: clientFor(changes, missing) });
      },
    }), new RegExp(`${message}: ${name}`));
    assert.deepEqual(order, ['diff', 'deploy', 'verify']);
  });
}
