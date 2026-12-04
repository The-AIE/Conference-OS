/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';

const workflows = resolve(import.meta.dirname, '../.github/workflows');

function failures(source) {
  const doc = load(source);
  const references = Object.values(doc?.jobs ?? {}).flatMap((job) =>
    [job.uses, ...(job.steps ?? []).map((step) => step.uses)]
      .filter((value) => value !== undefined));
  return references.flatMap((reference) => {
    assert.equal(typeof reference, 'string', 'uses must be a literal string');
    // The repository separately checks its reusable-workflow SHA ancestry.
    // AGENTS.md and the existing workflow lint do not require actions/* pins.
    if (/^(?:\.\/|docker:\/\/|actions\/|the-aie\/conference-os\/)/i.test(reference)) return [];
    if (!/^[^/]+\/[^@]+@[0-9a-f]{40}$/.test(reference)) return [`Unpinned: ${reference}`];
    const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const annotated = new RegExp(`^\\s*(?:-\\s*)?uses:\\s*["']?${escaped}["']?\\s+#\\s+v\\d[\\w.+-]*\\s*$`, 'm');
    return annotated.test(source) ? [] : [`Missing version comment: ${reference}`];
  });
}

function fixture(reference, comment = '') {
  return `jobs:\n  check:\n    steps:\n      - uses: ${reference}${comment}\n`;
}

test('all third-party GitHub Actions use full commit SHAs with version comments', () => {
  const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length > 0);
  const errors = files.flatMap((file) => failures(readFileSync(resolve(workflows, file), 'utf8'))
    .map((error) => `${file}: ${error}`));
  assert.deepEqual(errors, []);
});

test('mutable tags, branches and short SHAs fail the third-party action contract', () => {
  for (const ref of ['v1', 'main', 'abcdef0']) {
    assert.deepEqual(failures(fixture(`example/action@${ref}`, ' # v1')), [`Unpinned: example/action@${ref}`]);
  }
});

test('a full SHA requires its version comment on the uses line', () => {
  const reference = `example/action@${'a'.repeat(40)}`;
  assert.deepEqual(failures(fixture(reference)), [`Missing version comment: ${reference}`]);
  assert.deepEqual(failures(`# v1\n${fixture(reference)}`), [`Missing version comment: ${reference}`]);
  assert.deepEqual(failures(fixture(reference, ' # v1.2.3')), []);
});

test('the contract covers reusable third-party workflows and preserves local policy', () => {
  assert.deepEqual(failures('jobs:\n  check:\n    uses: example/action/.github/workflows/check.yml@v1\n'),
    ['Unpinned: example/action/.github/workflows/check.yml@v1']);
  for (const reference of ['./.github/workflows/local.yml', 'actions/checkout@v7',
    `docker://example/image@sha256:${'a'.repeat(64)}`,
    `The-AIE/conference-os/.github/workflows/check.yml@${'a'.repeat(40)}`]) {
    assert.deepEqual(failures(fixture(reference)), []);
  }
});
