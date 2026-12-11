/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import path from 'node:path';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createModuleGraph, repositoryRoot, moduleDependencies, dependencyStats, boundaryCause } from './module-dependencies.mjs';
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
  graph.snapshot(() => {
  assert.equal(graph.reaches(a, forbidden), null);
  const before = { ...graph.stats };
  assert.ok(before.realpaths > 0);
  assert.equal(graph.reaches(b, forbidden), null);
  graph.targets(edge('./b'), a); graph.targets(edge('./b'), a);
  assert.equal(graph.stats.realpaths, before.realpaths);
  assert.equal(graph.stats.parses, before.parses);
  assert.equal(graph.stats.resolutions, before.resolutions);
  assert.equal(graph.stats.visits, before.visits);
  });
  write('missing.ts', 'import "#/app/new";');
  assert.deepEqual(graph.reaches(b, forbidden), [b, path.join(root, 'missing.ts'), path.join(root, 'src/app/new')]);
  write('missing.ts', 'export {};');
  assert.equal(graph.reaches(a, forbidden), null);
  write('b.ts', 'import "./a"; import "#/app/changed";');
  graph.snapshot(() => {
    assert.deepEqual(graph.reaches(a, forbidden), [a, b, path.join(root, 'src/app/changed')]);
    assert.deepEqual(graph.reaches(b, forbidden), [b, path.join(root, 'src/app/changed')]);
  });
});
test('dynamic expansion filters files, mid-segment prefixes, ignored trees and dangling links', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'src/lib/from.ts');
  write('src/app/page.ts', 'export {};'); write('src/application/ok.ts', 'export {};');
  write('dynamic/real.ts', 'export {};'); mkdirSync(path.join(root, 'dynamic/directory.ts'));
  for (const ignored of ['.git', '.next', 'node_modules', 'dist', 'build', 'vendor', 'out', '.vercel', '.turbo', 'test-results', 'playwright-report']) write(`dynamic/${ignored}/bad.ts`, 'import "#/app/page";');
  symlinkSync(path.join(root, 'missing.ts'), path.join(root, 'dynamic/dangling.ts'));
  symlinkSync(path.join(root, 'dynamic'), path.join(root, 'dynamic/cycle'));
  assert.deepEqual(graph.targets(edge(path.join(root, 'dynamic/') , true), from), [path.join(root, 'dynamic/real.ts')]);
  assert.ok(graph.targets(edge('#/ap', true), from).includes(path.join(root, 'src/app/page.ts')));
  assert.deepEqual(graph.targets(edge('#/application/', true), from), [path.join(root, 'src/application/ok.ts')]);
});
test('upload helpers and their component consumers have no transitive app dependency', () => {
  const graph = createModuleGraph();
  for (const file of ['router', 'task-attachment']) {
    const source = ts.createSourceFile(`${file}.ts`, readFileSync(path.join(repositoryRoot, `src/lib/uploadthing/${file}.ts`), 'utf8'), ts.ScriptTarget.Latest);
    assert.ok(source.statements.some(node => ts.isImportDeclaration(node) && node.moduleSpecifier.text === './shared' && node.importClause?.namedBindings?.elements?.some(binding => binding.name.text === 'rejectUploadedFile')));
  }
  assert.ok(graph.dependencies(path.join(repositoryRoot, 'src/lib/uploadthing/shared.ts')).every(edge => !['./router', './task-attachment'].includes(edge.value)));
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
for (const parent of ['build', 'out', 'dist', 'vendor', 'generated', 'coverage']) {
  test(`checkout under ${parent} retains generated source edges`, t => {
    const { root, write } = fixture(t), nested = path.join(root, parent);
    write(`${parent}/tsconfig.json`, '{}');
    write(`${parent}/src/lib/a.ts`, `import "./reports/${parent}/b";`);
    write(`${parent}/src/lib/reports/${parent}/b.ts`, 'import "../../../app/missing";');
    const graph = createModuleGraph(undefined, { root: nested });
    assert.deepEqual(graph.reaches(path.join(nested, 'src/lib/a.ts'), f => f.includes('/src/app/')),
      ['src/lib/a.ts', `src/lib/reports/${parent}/b.ts`, 'src/app/missing'].map(f => path.join(nested, f)));
  });
}
test('parsing is shared by exact content; ordinary calls never create a checker', () => {
  const before = { ...dependencyStats }, file = 'cache-test.ts';
  moduleDependencies('import { createRequire } from "module"; const plain = make.bind(null); plain();', file);
  moduleDependencies('import { createRequire } from "module"; const plain = make.bind(null); plain();', file);
  assert.equal(dependencyStats.parses - before.parses, 1);
  assert.equal(dependencyStats.programs, before.programs);
  moduleDependencies('require("@/app/example");', file);
  assert.equal(dependencyStats.parses - before.parses, 2);
  assert.equal(dependencyStats.programs - before.programs, 1);
});
test('walk I/O is bounded independently of earlier roots; concurrent edits fail closed', t => {
  const { root, write, graph } = fixture(t), never = () => false;
  let first;
  for (let i = 0; i < 10; i++) {
    write(`file${i}.ts`, 'plain();');
    const before = graph.stats.observations;
    graph.reaches(path.join(root, `file${i}.ts`), never);
    first ??= graph.stats.observations - before;
    assert.equal(graph.stats.observations - before, first);
  }
  assert.throws(() => graph.snapshot(() => {
    graph.reaches(path.join(root, 'file0.ts'), never);
    write('file0.ts', 'import "#/app/mutated";');
  }), error => /changed CHANGED: file0.ts/.test(boundaryCause(error)));
});
test('failure causes distinguish malformed config, missing source and programmer errors without source text', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'from.ts');
  write('tsconfig.json', '{ malformed secret_source');
  assert.throws(() => graph.targets(edge('#/app/x'), from), error => /^config TS\d+: tsconfig.json$/.test(boundaryCause(error)));
  assert.throws(() => graph.dependencies(from), error => boundaryCause(error) === 'read ENOENT: from.ts');
  assert.equal(boundaryCause(new TypeError('private identifier')), 'TypeError in dependency analysis');
  const denied = createModuleGraph(() => { throw Object.assign(new Error('private identifier'), { code: 'EACCES' }); }, { root });
  assert.throws(() => denied.dependencies(from), error => boundaryCause(error) === 'read EACCES: from.ts');
});
test('boundary walks only non-lib intermediates; other library files are checked independently', t => {
  const { root, write } = fixture(t), lib = path.join(root, 'src/lib/b.ts'), component = path.join(root, 'src/components/c.ts');
  write('src/lib/b.ts', 'import "#/app/page";'); write('src/components/c.ts', 'import "#/app/page";');
  const graph = createModuleGraph(undefined, { root, stop: file => file === lib }), app = file => file.includes('/src/app/');
  assert.equal(graph.reaches(lib, app), null); assert.equal(graph.stats.parses, 0);
  assert.deepEqual(graph.targets(edge('#/app/page'), lib), [path.join(root, 'src/app/page')]);
  assert.deepEqual(graph.reaches(component, app), [component, path.join(root, 'src/app/page')]);
});
test('directory probes ignore unrelated siblings but enumerated dependencies remain stamped', t => {
  const { root, write, graph } = fixture(t), from = path.join(root, 'from.ts');
  write('value.ts', 'export {};'); write('dynamic/existing.ts', 'export {};');
  graph.snapshot(() => {
    assert.deepEqual(graph.targets(edge('./value'), from), [path.join(root, 'value.ts')]);
    write('unrelated.log', 'scan output');
  });
  assert.throws(() => graph.snapshot(() => {
    graph.targets(edge('./dynamic/', true), from);
    write('dynamic/new.ts', 'import "#/app/page";');
  }), error => /changed CHANGED:/.test(boundaryCause(error)));
});
