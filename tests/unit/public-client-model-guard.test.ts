/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const models = new Set(['Event', 'Session', 'VirtualSession', 'Registration', 'Venue', 'TicketType']);
// Exact path:type-reference entries only; each exception must explain its safe boundary.
const exceptions: Record<string, string> = {};
function findings(file: string, text: string, load = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : undefined): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (!source.statements.some(s => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === 'use client')) return [];
  const imports = new Map<string, string>();
  const namespaces = new Set<string>();
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== '@prisma/client') continue;
    const bindings = node.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
      const name = item.propertyName?.text ?? item.name.text;
      if (models.has(name)) imports.set(item.name.text, name);
      if (name === 'Prisma') namespaces.add(item.name.text);
    }
  }
  const found: string[] = [];
  const visited = new Set<string>();
  // Follow imported DTO aliases, but never traverse imported action/function bodies.
  function inspectImportedType(name: string) {
    for (const declaration of source.statements) {
      if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier)) continue;
      const bindings = declaration.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      const binding = bindings.elements.find(item => item.name.text === name);
      if (!binding) continue;
      const spec = declaration.moduleSpecifier.text;
      const base = spec.startsWith('.') ? join(dirname(file), spec) : spec.startsWith('@/') ? join('src', spec.slice(2)) : null;
      if (!base) continue;
      for (const path of [base + '.ts', base + '.tsx', join(base, 'index.ts')]) {
        const imported = load(path);
        if (imported === undefined || visited.has(path + name)) continue;
        visited.add(path + name);
        const parsed = ts.createSourceFile(path, imported, ts.ScriptTarget.Latest, true);
        const target = binding.propertyName?.text ?? binding.name.text;
        const types = parsed.statements.filter(n => (ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) && n.name.text === target);
        const imports = parsed.statements.filter(ts.isImportDeclaration).map(n => n.getText(parsed)).join('\n');
        for (const type of types) {
          found.push(...findings(file, `'use client';\n${imports}\n${type.getText(parsed)}`, () => undefined));
        }
      }
    }
  }
  function visit(node: ts.Node) {
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName;
      if (ts.isQualifiedName(name) && ts.isIdentifier(name.left) && namespaces.has(name.left.text) && name.right.text.endsWith('GetPayload') && models.has(name.right.text.replace(/GetPayload$/, ''))) {
        const query = node.typeArguments?.[0];
        const selected = query && ts.isTypeLiteralNode(query) && query.members.some(member => member.name?.getText(source) === 'select');
        if (!selected) found.push(`${file}:${node.getText(source)}`);
      }
      const model = ts.isIdentifier(name) ? imports.get(name.text)
        : ts.isIdentifier(name.left) && namespaces.has(name.left.text) && models.has(name.right.text) ? name.right.text : undefined;
      if (!model && ts.isIdentifier(name)) inspectImportedType(name.text);
      if (model) {
        const parent = node.parent;
        // An explicit literal Pick is an allowlist; Omit/Partial/arrays/intersections are not.
        const pick = ts.isTypeReferenceNode(parent) && parent.typeName.getText(source) === 'Pick' && parent.typeArguments?.[0] === node;
        const keys = pick ? parent.typeArguments?.[1] : undefined;
        const literalKeys = keys && (ts.isLiteralTypeNode(keys) && ts.isStringLiteral(keys.literal) || ts.isUnionTypeNode(keys) && keys.types.every(k => ts.isLiteralTypeNode(k) && ts.isStringLiteral(k.literal)));
        if (!literalKeys) found.push(`${file}:${node.getText(source)}`);
      }
    }
    if (ts.isImportTypeNode(node) && node.argument.getText(source).includes('@prisma/client') && node.qualifier && models.has(node.qualifier.getText(source))) {
      found.push(`${file}:${node.getText(source)}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...new Set(found)];
}
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
function unallowed(entries: string[], allowlist: Record<string, string>) {
  return entries.filter(entry => !Object.hasOwn(allowlist, entry) || !allowlist[entry].trim());
}
it('public client components never declare whole Prisma model types', () => {
  const all = files('src/app/(public)').flatMap(file => findings(relative('.', file), readFileSync(file, 'utf8')));
  expect(unallowed(all, exceptions)).toEqual([]);
  expect(Object.keys(exceptions).filter(entry => !all.includes(entry))).toEqual([]);
});
it.each([...models])('rejects whole %s props, aliases, arrays, and broad wrappers', model => {
  for (const type of ['Row', 'Row[]', 'Array<Row>', "Omit<Row, 'id'>", 'Partial<Row>', 'Row & { extra: string }']) {
    expect(findings('fixture.tsx', `'use client'; import type { ${model} as Row } from '@prisma/client'; type Alias = ${type}; interface Props { row: Alias }`)).toEqual(['fixture.tsx:Row']);
  }
});
it('rejects namespace types and permits only explicit literal Pick DTOs', () => {
  expect(findings('fixture.tsx', `'use client'; import * as DB from '@prisma/client'; interface Props { event: DB.Event }`)).toEqual(['fixture.tsx:DB.Event']);
  expect(findings('fixture.tsx', `'use client'; import type { Event } from '@prisma/client'; type DTO = Pick<Event, 'id' | 'name'>; interface Props { event: DTO }`)).toEqual([]);
  expect(findings('fixture.tsx', `'use client'; import type { Event } from '@prisma/client'; type DTO = Pick<Event, keyof Event>;`)).toEqual(['fixture.tsx:Event']);
});
it('exceptions require exact path and type plus a justification, never wildcards', () => {
  const entries = ['one.tsx:Event', 'two.tsx:Event', 'one.tsx:Session'];
  expect(unallowed(entries, { 'one.tsx:Event': 'Reviewed public projection.' })).toEqual(entries.slice(1));
  expect(unallowed(entries, { '*.tsx:Event': 'Not an exact entry.' })).toEqual(entries);
  expect(unallowed(entries, { 'one.tsx:Event': '' })).toEqual(entries);
});

it('rejects whole models hidden behind an imported DTO alias or inline import', () => {
  expect(findings('fixture.tsx', `'use client'; import type { UnsafeDTO } from './dto'; interface Props { event: UnsafeDTO }`, path => path === 'dto.ts' ? `import type { Event } from '@prisma/client'; export type UnsafeDTO = Event;` : undefined)).toEqual(['fixture.tsx:Event']);
  expect(findings('fixture.tsx', `'use client'; interface Props { event: import('@prisma/client').Event }`)).toHaveLength(1);
});

it('rejects Prisma payload types with implicit whole rows and accepts explicit selects', () => {
  const source = (query: string) => `'use client'; import type { Prisma } from '@prisma/client'; type DTO = Prisma.EventGetPayload<${query}>;`;
  expect(findings('fixture.tsx', source('{}'))).toHaveLength(1);
  expect(findings('fixture.tsx', source('{ include: { venue: true } }'))).toHaveLength(1);
  expect(findings('fixture.tsx', source('{ select: { id: true; name: true } }'))).toEqual([]);
});
