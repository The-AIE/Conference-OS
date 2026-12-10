/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createModuleGraph, repositoryRoot, moduleDependencies } from './module-dependencies.mjs';

test('actual inventory graph is acyclic even with static discount validation', () => {
  const transaction = path.join(repositoryRoot, 'src/lib/inventory/transactions.ts');
  const discount = path.join(repositoryRoot, 'src/lib/discount-usage.ts');
  const reservations = path.join(repositoryRoot, 'src/lib/inventory/reservations.ts');
  for (const spelling of ['@/lib/inventory/reservations', './inventory/reservations.js']) {
    const graph = createModuleGraph(file => readFileSync(file, 'utf8').replace('@/lib/inventory/reservations', spelling));
    assert.ok(graph.reaches(transaction, file => file === discount));
    assert.equal(graph.reaches(discount, file => file === transaction), null);
  }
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

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'cos-graph-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, source) => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), source); };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', paths: { '#/*': ['./src/*'] } } }));
  return { root, write, graph: createModuleGraph(undefined, { root }) };
}
const edge = (value, dynamic = false) => ({ value, dynamic });
test('configured aliases, substitutions, symlinks and changed mappings resolve canonically', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'src/lib/from.ts');
  write('src/lib/value.ts', 'export const value = 1;');
  symlinkSync(path.join(root, 'src/lib/value.ts'), path.join(root, 'linked.ts'));
  for (const specifier of ['#/lib/value.js', './value', path.join(root, 'linked.ts')]) {
    assert.deepEqual(graph.targets(edge(specifier), from), [path.join(root, 'src/lib/value.ts')]);
  }
  write('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '#/*': ['./other/*'] } } }));
  write('other/lib/value.ts', 'export const value = 2;');
  assert.deepEqual(graph.targets(edge('#/lib/value.js'), from), [path.join(root, 'other/lib/value.ts')]);
  assert.deepEqual(graph.targets(edge('#/application/missing'), from), []);
});
test('safe cycles and repeated edges reuse work, then invalidate on file and resolution changes', t => {
  const { root, write, graph } = fixture(t), a = path.join(root, 'a.ts'), b = path.join(root, 'b.ts');
  const forbidden = file => file.includes('/src/app/');
  write('a.ts', 'import "./b"; import "./b";'); write('b.ts', 'import "./a"; import "./missing";');
  assert.equal(graph.reaches(a, forbidden), null);
  const before = { ...graph.stats };
  assert.ok(before.realpaths > 0);
  assert.equal(graph.reaches(b, forbidden), null);
  graph.targets(edge('./b'), a); graph.targets(edge('./b'), a);
  assert.equal(graph.stats.realpaths, before.realpaths);
  assert.equal(graph.stats.parses, before.parses);
  assert.equal(graph.stats.resolutions, before.resolutions);
  assert.equal(graph.stats.visits, before.visits);
  write('missing.ts', 'import "#/app/new";');
  assert.deepEqual(graph.reaches(b, forbidden), [b, path.join(root, 'missing.ts'), path.join(root, 'src/app/new')]);
  write('missing.ts', 'export {};');
  assert.equal(graph.reaches(a, forbidden), null);
  write('b.ts', 'import "./a"; import "#/app/changed";');
  assert.deepEqual(graph.reaches(a, forbidden), [a, b, path.join(root, 'src/app/changed')]);
  assert.deepEqual(graph.reaches(b, forbidden), [b, path.join(root, 'src/app/changed')]);
});
test('dynamic expansion filters files, mid-segment prefixes, ignored trees and dangling links', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'src/lib/from.ts');
  write('src/app/page.ts', 'export {};'); write('src/application/ok.ts', 'export {};');
  write('dynamic/real.ts', 'export {};'); mkdirSync(path.join(root, 'dynamic/directory.ts'));
  for (const ignored of ['.git', '.next', 'node_modules', 'dist', 'build', 'vendor', 'generated', 'out', '.vercel', '.turbo', 'test-results', 'playwright-report']) write(`dynamic/${ignored}/bad.ts`, 'import "#/app/page";');
  symlinkSync(path.join(root, 'missing.ts'), path.join(root, 'dynamic/dangling.ts'));
  symlinkSync(path.join(root, 'dynamic'), path.join(root, 'dynamic/cycle'));
  assert.deepEqual(graph.targets(edge(path.join(root, 'dynamic/') , true), from), [path.join(root, 'dynamic/real.ts')]);
  assert.ok(graph.targets(edge('#/ap', true), from).includes(path.join(root, 'src/app/page.ts')));
  assert.deepEqual(graph.targets(edge('#/application/', true), from), [path.join(root, 'src/application/ok.ts')]);
});

test('upload helpers and their component consumers have no transitive app dependency', () => {
  const graph = createModuleGraph();
  const isApp = file => file.startsWith(path.join(repositoryRoot, 'src/app') + path.sep);
  for (const name of ['src/lib/uploadthing/index.ts', 'src/components/hosted-image-field.tsx', 'src/components/bug-report-screenshot-field.tsx']) {
    assert.equal(graph.reaches(path.join(repositoryRoot, name), isApp), null);
  }
});

test('resolution invalidates when symlinks and extended path mappings change', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'from.ts');
  write('base.json', JSON.stringify({ compilerOptions: { paths: { '#/*': ['./one/*'] } } }));
  write('tsconfig.json', '{"extends":"./base.json"}');
  write('one/value.ts', 'export {};'); write('two/value.ts', 'export {};');
  assert.deepEqual(graph.targets(edge('#/value'), from), [path.join(root, 'one/value.ts')]);
  write('base.json', JSON.stringify({ compilerOptions: { paths: { '#/*': ['./two/*'] } } }));
  assert.deepEqual(graph.targets(edge('#/value'), from), [path.join(root, 'two/value.ts')]);
  symlinkSync(path.join(root, 'one'), path.join(root, 'link'));
  assert.deepEqual(graph.targets(edge('./link/value.js'), from), [path.join(root, 'one/value.ts')]);
  rmSync(path.join(root, 'link')); symlinkSync(path.join(root, 'two'), path.join(root, 'link'));
  assert.deepEqual(graph.targets(edge('./link/value.js'), from), [path.join(root, 'two/value.ts')]);
});
