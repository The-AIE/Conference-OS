/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";



import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanupOptions, cleanupTransferredRegistrationData, runCleanup } from './cleanup-transferred-registration-data.mjs';
import { PRODUCTION_DATABASE_HOST_MARKER } from './database-env-guard.mjs';

const cutoff = new Date('2026-01-02');
const env = { DATABASE_URL: 'postgresql://user:password@localhost/disposable' };
function fixture() {
  const registrations = [{ id: 'transferred', transferredAt: cutoff }, { id: 'untouched', transferredAt: null }];
  let stored = Object.fromEntries(['registrationAnswer', 'directoryProfile'].map((table) => [table, [
    { id: 'old', registrationId: 'transferred', createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01') },
    { id: 'at-cutoff', registrationId: 'transferred', createdAt: cutoff, updatedAt: cutoff },
    { id: 'new', registrationId: 'transferred', createdAt: new Date('2026-01-03'), updatedAt: new Date('2026-01-03') },
    { id: 'other', registrationId: 'untouched', createdAt: new Date('2026-01-01') },
  ] ]));
  stored.directoryProfile.push(
    { id: 'edited-at', registrationId: 'transferred', createdAt: new Date('2026-01-01'), updatedAt: cutoff },
    { id: 'edited-after', registrationId: 'transferred', createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-03') },
  );
  let fail = false;
  let conflicts = 0;
  const transactionOptions = [];
  const db = {
    registration: { findMany: async ({ cursor }) => cursor ? [] : registrations.filter((r) => r.transferredAt).map(({ id }) => ({ id })) },
    $transaction: async (callback, options) => {
      transactionOptions.push(options);
      if (conflicts-- > 0) throw Object.assign(new Error('retry'), { code: 'P2034' });
      const pending = structuredClone(stored);
      const tx = { registration: { findUnique: async ({ where }) => registrations.find((r) => r.id === where.id) } };
      for (const table of Object.keys(pending)) {
        const eligible = (row, where) => row.registrationId === where.registrationId &&
          (!where.createdAt || row.createdAt < where.createdAt.lt) &&
          (!where.updatedAt || (where.updatedAt.lt ? row.updatedAt < where.updatedAt.lt : row.updatedAt >= where.updatedAt.gte));
        tx[table] = {
          count: async ({ where }) => pending[table].filter((row) => eligible(row, where)).length,
          deleteMany: async ({ where }) => {
            if (fail && table === 'directoryProfile') throw new Error('injected failure');
            const before = pending[table].length;
            pending[table] = pending[table].filter((row) => !eligible(row, where));
            return { count: before - pending[table].length };
          },
        };
      }
      const result = await callback(tx);
      stored = pending;
      return result;
    },
    $disconnect: async () => {},
  };
  return {
    db,
    snapshot: () => structuredClone(stored),
    fail: () => { fail = true; },
    conflict: (n) => { conflicts = n; },
    transactionOptions,
  };
}

test('dry-run is default and preserves stored data; apply is idempotent and respects the creation cutoff', async () => {
  const f = fixture();
  const before = f.snapshot();
  assert.equal(cleanupOptions([], env).apply, false);
  assert.deepEqual(await cleanupTransferredRegistrationData(f.db), { registrations: 1, answers: 1, profiles: 1, profilesUpdatedSinceTransfer: 4 });
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(await cleanupTransferredRegistrationData(f.db, { apply: true }), { registrations: 1, answers: 1, profiles: 1, profilesUpdatedSinceTransfer: 4 });
  assert.deepEqual(f.snapshot().registrationAnswer.map((r) => r.id), ['at-cutoff', 'new', 'other']);
  assert.deepEqual(f.snapshot().directoryProfile.map((r) => r.id), ['at-cutoff', 'new', 'other', 'edited-at', 'edited-after']);
  assert.deepEqual(await cleanupTransferredRegistrationData(f.db, { apply: true }), { registrations: 0, answers: 0, profiles: 0, profilesUpdatedSinceTransfer: 4 });
});

test('a failure rolls back both tables; serialization conflicts retry within a bounded budget', async () => {
  const f = fixture();
  const before = f.snapshot();
  f.fail();
  await assert.rejects(cleanupTransferredRegistrationData(f.db, { apply: true }), {
    name: 'Error', message: 'injected failure',
  });
  assert.deepEqual(f.snapshot(), before);
  const retry = fixture();
  retry.conflict(2);
  assert.equal((await cleanupTransferredRegistrationData(retry.db, { apply: true })).answers, 1);
  const exhausted = fixture();
  exhausted.conflict(3);
  await assert.rejects(cleanupTransferredRegistrationData(exhausted.db, { apply: true }), {
    name: 'Error', message: 'retry', code: 'P2034',
  });
  assert.deepEqual(exhausted.snapshot(), before);
});

test('rejects malformed arguments and unsafe targets before connecting, including in dry-run', async () => {
  for (const [target, message] of [
    [undefined, 'DATABASE_URL is required.'],
    [' ', 'DATABASE_URL is required.'],
    ['not-a-url', 'Refusing protected or unproven database target; owner override requires BACKFILL_FORCE=1.'],
    [`postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.neon.tech/db`, 'Refusing protected or unproven database target; owner override requires BACKFILL_FORCE=1.'],
    ['postgresql://u:p@unknown.example/db', 'Refusing protected or unproven database target; owner override requires BACKFILL_FORCE=1.'],
    ['postgresql://u:p@localhost/db?host=unknown.example', 'Refusing protected or unproven database target; owner override requires BACKFILL_FORCE=1.'],
  ]) {
    const connectCalls = [];
    const reportCalls = [];
    await assert.rejects(runCleanup({
      argv: [], env: { DATABASE_URL: target },
      connect: async (...args) => { connectCalls.push(args); return fixture().db; },
      report: (...args) => { reportCalls.push(args); },
    }), { name: 'Error', message });
    assert.equal(connectCalls.length, 0);
    assert.equal(reportCalls.length, 0);
  }
  for (const argv of [['--apply', '--dry-run'], ['--aplly'], ['--force']]) {
    assert.throws(() => cleanupOptions(argv, env), /Use either/);
  }
  for (const productionEnv of [{ NODE_ENV: 'production' }, { VERCEL_ENV: 'production' }]) {
    assert.throws(() => cleanupOptions([], { ...env, ...productionEnv }), /Refusing/);
  }
  const protectedEnv = { DATABASE_URL: `postgresql://u:p@${PRODUCTION_DATABASE_HOST_MARKER}.neon.tech/db` };
  for (const force of ['true', 'yes', '0']) assert.throws(() => cleanupOptions(['--apply'], { ...protectedEnv, BACKFILL_FORCE: force }));
  assert.equal(cleanupOptions(['--apply'], { ...protectedEnv, BACKFILL_FORCE: '1' }).apply, true);
});

test('reports only counts and disconnects after a failed run', async () => {
  const f = fixture();
  let disconnected = false;
  f.db.$disconnect = async () => { disconnected = true; };
  let summary;
  await runCleanup({ argv: [], env, connect: async () => f.db, report: (result) => { summary = result; } });
  assert.deepEqual(summary, { mode: 'dry-run', registrations: 1, answers: 1, profiles: 1, profilesUpdatedSinceTransfer: 4 });
  assert.equal(disconnected, true);
  disconnected = false;
  f.fail();
  const reportCalls = [];
  await assert.rejects(runCleanup({
    argv: ['--apply'], env, connect: async () => f.db,
    report: (...args) => { reportCalls.push(args); },
  }), { name: 'Error', message: 'injected failure' });
  assert.equal(reportCalls.length, 0);
  assert.equal(disconnected, true);
});

test('uses a serializable transaction with an explicit 15-second timeout', async () => {
  const f = fixture();
  await cleanupTransferredRegistrationData(f.db);
  assert.deepEqual(f.transactionOptions, [{ isolationLevel: 'Serializable', timeout: 15000 }]);
});

test('only an explicit flag includes inherited profiles edited at or after transfer; newer profiles stay', async () => {
  const f = fixture();
  const options = cleanupOptions(['--apply', '--include-edited-profiles'], env);
  assert.equal(options.includeEditedProfiles, true);
  assert.deepEqual(await cleanupTransferredRegistrationData(f.db, options), {
    registrations: 1, answers: 1, profiles: 3, profilesUpdatedSinceTransfer: 4,
  });
  assert.deepEqual(f.snapshot().directoryProfile.map((r) => r.id), ['at-cutoff', 'new', 'other']);
  assert.deepEqual(await cleanupTransferredRegistrationData(f.db, options), {
    registrations: 0, answers: 0, profiles: 0, profilesUpdatedSinceTransfer: 2,
  });
});
