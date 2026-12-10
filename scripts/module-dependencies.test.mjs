/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createModuleGraph, repositoryRoot, moduleDependencies } from './module-dependencies.mjs';

test('actual inventory graph is acyclic even with static discount validation', () => {
  const transaction = path.join(repositoryRoot, 'src/lib/inventory/transactions.ts');
  const discount = path.join(repositoryRoot, 'src/lib/discount-usage.ts');
  const reservations = path.join(repositoryRoot, 'src/lib/inventory/reservations.ts');
  const graph = createModuleGraph();
  assert.ok(graph.reaches(transaction, file => file === discount));
  assert.equal(graph.reaches(discount, file => file === transaction), null);
  const mutated = createModuleGraph(file => readFileSync(file, 'utf8') +
    (file === reservations ? '\nexport * from "./transactions";' : ''));
  assert.deepEqual(mutated.reaches(discount, file => file === transaction), [discount, reservations, transaction]);
});

test('dependency parsing ignores comments and strings but retains types and dynamic prefixes', () => {
  assert.deepEqual(moduleDependencies(`
    // import '@/app/fake';
    const text = "require('@/app/fake')";
    import type { X } from '@/lib/x';
    export * from '@/lib/y';
    import('@/app/' + name);
    require.resolve('@/app/z');
  `, 'example.ts').map(({ value, kind, dynamic }) => ({ value, kind, dynamic })), [
    { value: '@/lib/x', kind: 'static', dynamic: false },
    { value: '@/lib/y', kind: 'export', dynamic: false },
    { value: '@/app/', kind: 'dynamic', dynamic: true },
    { value: '@/app/z', kind: 'require', dynamic: false },
  ]);
});

test('wrapped specifiers preserve dependency values, prefixes and source ranges', () => {
  const source = 'import((("@/app/" as const) satisfies string)! + name); require(<string>"@/app/example");';
  const edges = moduleDependencies(source, 'example.ts');
  assert.deepEqual(edges.map(({ value, dynamic }) => ({ value, dynamic })), [
    { value: '@/app/', dynamic: true }, { value: '@/app/example', dynamic: false },
  ]);
  assert.deepEqual(edges.map(({ start, end }) => source.slice(start, end)), [
    '(("@/app/" as const) satisfies string)! + name', '<string>"@/app/example"',
  ]);
});

for (const extension of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']) {
  test(`loader bindings respect lexical scope in ${extension}`, () => {
    const edges = moduleDependencies(`
      import { createRequire as make } from 'node:module';
      const req = make(import.meta.url);
      function nested() { (req)('@/app/example'); }
      function shadow(req, require, make) {
        req('@/app/fake'); (require).resolve('@/app/fake');
        make(import.meta.url)('@/app/fake');
      }
      (require).resolve('@/lib/example');
    `, `example.${extension}`);
    assert.deepEqual(edges.map(({ value }) => value), ['node:module', '@/app/example', '@/lib/example']);
  });
}
