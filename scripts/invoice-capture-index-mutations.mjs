/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = 'scripts/dsar-index-validity.mjs';
const original = readFileSync(file, 'utf8');
const run = () => spawnSync(process.execPath, ['--test', 'scripts/invoice-capture-index-validity.test.mjs', 'scripts/dsar-index-validity.test.mjs'], { encoding: 'utf8', timeout: 30_000 });
const mutations = [
  ['invoice enrollment omitted', "entry.name !== '20261216221500_invoice_capture_order_index'", 'true'],
  ['validity ignored', 'row.valid !== true || row.ready !== true', 'row.ready !== true'],
  ['readiness ignored', 'row.valid !== true || row.ready !== true', 'row.valid !== true'],
  ['JSON operator unsupported', "'#>': 20, ", ''],
  ['JSON operator conflated', ': [operator, left, right]', ": [operator === '#>' ? '||' : operator, left, right]"],
  ['key expression ignored', 'method, keys, predicate', 'method, predicate'],
  ['predicate ignored', 'method, keys, predicate', 'method, keys'],
  ['same-named mismatched table accepted', 'namespace, table, method', 'namespace, method'],
  ['missing index accepted', 'if (missing.length)', 'if (false)'],
];
function passed(result) {
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stdout + result.stderr);
}
passed(run());
for (const [label, from, to] of mutations) {
  assert.equal(original.split(from).length, 2, `unique mutation anchor: ${label}`);
  try {
    writeFileSync(file, original.replace(from, to));
    const result = run();
    assert.equal(result.signal, null, `${label}: infrastructure failure`);
    assert.equal(result.status, 1, `${label}: survived or process failure`);
    assert.match(result.stdout, /ERR_ASSERTION/, `${label}: must fail assertions`);
    process.stdout.write(`KILLED ${label}\n`);
  } finally { writeFileSync(file, original); }
}
passed(run());
process.stdout.write(`${mutations.length}/${mutations.length} isolated mutations killed; restored suites pass\n`);
