/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dsarIndexNames, verifyDsarIndexes } from './dsar-index-validity.mjs';

const migrationsDir = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));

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
        return { rows: params[0].map((name) => ({ name, valid: !invalid.some((row) => row.name === name) })) };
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

for (const missingAll of [false, true]) {
  test(`rejects ${missingAll ? 'all' : 'one'} missing expected DSAR indexes`, async () => {
    const missing = 'CrmContact_email_lower_idx';
    class Client {
      async connect() {}
      async query(sql, [names]) {
        const present = missingAll ? [] : names.filter((name) => name !== missing);
        // PostgreSQL returns no invalid rows even when an expected index is absent.
        return { rows: sql.includes('NOT i.indisvalid') ? [] : present.map((name) => ({ name, valid: true })) };
      }
      async end() {}
    }
    await assert.rejects(
      verifyDsarIndexes('postgresql://unit:unit@localhost/unit', migrationsDir, { Client }),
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
        return { rows: names.filter((name) => !missing || !broken.includes(name)).map((name) => ({ name, valid: !broken.includes(name) })) };
      }
      async end() {}
    }
    await assert.rejects(verifyDsarIndexes('postgresql://unit:unit@localhost/unit', migrationsDir, { Client }), (error) => {
      assert.match(error.message, missing ? /Missing DSAR indexes/ : /Invalid DSAR indexes/);
      for (const name of broken) assert.ok(error.message.includes(name), name);
      return true;
    });
  });
}
