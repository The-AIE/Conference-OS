/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpSync, existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'settlement-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['tests/integration', 'src/lib/payments', 'bin']) mkdirSync(join(root, path), { recursive: true });
  for (const path of ['tests/integration/invoice-settlement-mutations.mjs', ...['invoice-identity', 'ticket-invoice', 'rejected-payment-refund', 'invoice-capture-refund', 'invoice-lifecycle'].map(name => `src/lib/payments/${name}.ts`)]) cpSync(new URL(`../${path}`, import.meta.url), join(root, path));
  // Simulate the child test protocol only. The real mutation run proves production assertions.
  writeFileSync(join(root, 'bin/npx'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync('baseline-started', 'yes\\n');
const args = process.argv.slice(2), pattern = args[args.indexOf('-t') + 1];
const failed = pattern !== '.*';
fs.writeFileSync(args.find(arg => arg.startsWith('--outputFile=')).slice(13), JSON.stringify({ testResults: [{ assertionResults: failed ? ['paid', 'void', 'uncollectible'].map(status => ({ status: 'failed', fullName: 'signal: ' + status + ' fixture', failureMessages: ['AssertionError: expected guarded behavior'] })) : [] }] }));
process.exit(failed ? 1 : 0);
`, { mode: 0o755 });
  return { root, run: args => spawnSync(process.execPath, [join(root, 'tests/integration/invoice-settlement-mutations.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` } }) };
}

test('unknown explicit mutation fails before baseline, including an empty name', t => {
  const f = fixture(t);
  for (const name of ['capture-deadline-typo', '']) {
    const result = f.run([name]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown settlement mutation/);
    assert.equal(existsSync(join(f.root, 'baseline-started')), false);
  }
});

test('no mutation argument executes all cases and both baselines', t => {
  const f = fixture(t), result = f.run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split('\n').filter(line => line.startsWith('KILLED ')).length, 19);
  assert.match(result.stdout, /All settlement mutations killed; restored source passed/);
  assert.equal(readFileSync(join(f.root, 'baseline-started'), 'utf8').trim().split('\n').length, 21);
});
