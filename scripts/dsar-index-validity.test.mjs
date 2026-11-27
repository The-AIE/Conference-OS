/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dsarIndexNames, verifyDsarIndexes } from './dsar-index-validity.mjs';

const migrationsDir = new URL('../prisma/migrations/', import.meta.url).pathname;

test('checks every committed DSAR index, including ordinary and expression indexes', () => {
  const names = dsarIndexNames(migrationsDir);
  assert.ok(names.length > 60);
  assert.ok(names.includes('AuditLog_actorId_idx'));
  assert.ok(names.includes('CrmContact_email_lower_idx'));
  assert.ok(names.includes('DataSubjectRequest_activeErasureKey_key'));
});

for (const invalid of [[], [{ name: 'CrmContact_email_lower_idx' }]]) {
  test(`index validity check ${invalid.length ? 'rejects invalid indexes' : 'accepts valid indexes'}`, async () => {
    const calls = [];
    class Client {
      async connect() { calls.push('connect'); }
      async query(sql, params) {
        assert.match(sql, /NOT i.indisvalid/);
        assert.match(sql, /n.nspname = \$2/);
        assert.ok(params[0].includes('CrmContact_email_lower_idx'));
        assert.equal(params[1], 'tenant');
        return { rows: invalid };
      }
      async end() { calls.push('end'); }
    }
    const result = verifyDsarIndexes('postgresql://unit:unit@localhost/unit?schema=tenant', migrationsDir, { Client });
    if (invalid.length) await assert.rejects(result, /Invalid DSAR indexes: CrmContact_email_lower_idx/);
    else await result;
    assert.deepEqual(calls, ['connect', 'end']);
  });
}

test('catalog failures fail closed, redact credentials, and close the connection', async () => {
  let ended = false;
  const url = 'postgresql://unit:private-test-password@localhost/unit';
  class Client {
    async connect() {}
    async query() { throw new Error(`cannot query ${url}`); }
    async end() { ended = true; }
  }
  await assert.rejects(verifyDsarIndexes(url, migrationsDir, { Client }), (error) => {
    assert.doesNotMatch(error.message, /private-test-password/);
    assert.match(error.message, /DSAR index verification failed/);
    return true;
  });
  assert.equal(ended, true);
});
