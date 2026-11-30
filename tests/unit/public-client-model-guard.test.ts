/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This syntax-only guard covers named, namespace, and inline model imports; local/imported
 * aliases, interfaces, re-exports, arrays, intersections, generic arguments, and standard
 * Pick/Omit-style wrappers; Prisma GetPayload and named-namespace Result/Args helpers; and
 * Awaited<ReturnType<typeof prisma.model.findFirst/findUnique/findMany>> from the canonical
 * @/lib/db import.
 *
 * It does not run the TypeScript checker. It therefore does not infer rows hidden only in
 * external package aliases or imported function implementations, recognize computed or
 * locally constructed delegate access, or prove which runtime values are serialized.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const models = new Set(['Event', 'Session', 'VirtualSession', 'Registration', 'Venue', 'TicketType']);
const delegateModels = new Map([...models].map(model => [model[0].toLowerCase() + model.slice(1), model]));
// Read the schema contract so newly added relations cannot silently act like scalar fields.
const schemaModels = [...readFileSync('prisma/schema.prisma', 'utf8').matchAll(/^model (\w+) \{([^]*?)^\}/gm)];
const modelNames = new Set(schemaModels.map(([, name]) => name));
const relations = new Map(schemaModels.map(([, name, body]) => [name,
  new Map([...body.matchAll(/^\s*(\w+)\s+(\w+)(?:\[\]|\?)?\s/gm)]
    .filter(([, , type]) => modelNames.has(type)).map(([, field, type]) => [field, type])),
]));
function hasExplicitRelations(model: string, query: ts.TypeNode | undefined): boolean {
  if (!query || !ts.isTypeLiteralNode(query)) return false;
  const property = (name: string) => query.members.find(member => member.name &&
    (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) && member.name.text === name);
  if (property('include')) return false;
  const select = property('select');
  if (!select || !ts.isPropertySignature(select) || !select.type || !ts.isTypeLiteralNode(select.type)) return false;
  return select.type.members.every(member => {
    if (!ts.isPropertySignature(member) || !member.name || !(ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) return false;
    const relatedModel = relations.get(model)?.get(member.name.text);
    if (!relatedModel || member.type && ts.isLiteralTypeNode(member.type) && member.type.literal.kind === ts.SyntaxKind.FalseKeyword) return true;
    return hasExplicitRelations(relatedModel, member.type);
  });
}
// Exact path:type-reference entries only; each exception must explain its safe boundary.
const exceptions: Record<string, string> = {};
function findings(file: string, text: string, load = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : undefined): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (!source.statements.some(s => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === 'use client')) return [];
  const found: string[] = [];
  const visited = new Set<string>();
  const sources = new Map<string, ts.SourceFile>([[file, source]]);
  const bindingsBySource = new Map<ts.SourceFile, { imports: Map<string, string>; namespaces: Set<string> }>();
  const prismaValuesBySource = new Map<ts.SourceFile, Set<string>>();
  function importedSource(from: ts.SourceFile, spec: string) {
    const base = spec.startsWith('.') ? join(dirname(from.fileName), spec) : spec.startsWith('@/') ? join('src', spec.slice(2)) : null;
    if (!base) return;
    for (const path of [base + '.ts', base + '.tsx', join(base, 'index.ts'), join(base, 'index.tsx')]) {
      if (sources.has(path)) return sources.get(path);
      const text = load(path);
      if (text === undefined) continue;
      const parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      sources.set(path, parsed);
      return parsed;
    }
  }
  // Keep the original declaration context so relative imports and local aliases resolve.
  // Traverse only referenced types, never imported action/function bodies or unrelated types.
  function inspectType(context: ts.SourceFile, name: string) {
    const key = `${context.fileName}:${name}`;
    if (visited.has(key)) return;
    visited.add(key);
    for (const declaration of context.statements) {
      if ((ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration)) && declaration.name.text === name) {
        visit(declaration, context);
      }
      if (ts.isImportDeclaration(declaration) && ts.isStringLiteral(declaration.moduleSpecifier)) {
        const bindings = declaration.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        const binding = bindings.elements.find(item => item.name.text === name);
        if (!binding) continue;
        if (declaration.moduleSpecifier.text === '@prisma/client' && models.has(binding.propertyName?.text ?? name)) {
          found.push(`${file}:${name}`);
          continue;
        }
        const imported = importedSource(context, declaration.moduleSpecifier.text);
        if (imported) inspectType(imported, binding.propertyName?.text ?? binding.name.text);
      }
      if (ts.isExportDeclaration(declaration) && declaration.moduleSpecifier && ts.isStringLiteral(declaration.moduleSpecifier)) {
        const clause = declaration.exportClause;
        const binding = clause && ts.isNamedExports(clause) ? clause.elements.find(item => item.name.text === name) : undefined;
        if (clause && !binding) continue;
        if (declaration.moduleSpecifier.text === '@prisma/client' && models.has(binding?.propertyName?.text ?? name)) {
          found.push(`${file}:${name}`);
          continue;
        }
        const imported = importedSource(context, declaration.moduleSpecifier.text);
        if (imported) inspectType(imported, binding?.propertyName?.text ?? name);
      }
    }
  }
  function prismaBindings(context: ts.SourceFile) {
    const cached = bindingsBySource.get(context);
    if (cached) return cached;
    const imports = new Map<string, string>();
    const namespaces = new Set<string>();
    for (const declaration of context.statements) {
      if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier) || declaration.moduleSpecifier.text !== '@prisma/client') continue;
      const bindings = declaration.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
        const name = item.propertyName?.text ?? item.name.text;
        if (models.has(name)) imports.set(item.name.text, name);
        if (name === 'Prisma') namespaces.add(item.name.text);
      }
    }
    const result = { imports, namespaces };
    bindingsBySource.set(context, result);
    return result;
  }
  function prismaValues(context: ts.SourceFile) {
    const cached = prismaValuesBySource.get(context);
    if (cached) return cached;
    const values = new Set<string>();
    for (const declaration of context.statements) {
      if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier) ||
        declaration.moduleSpecifier.text !== '@/lib/db') continue;
      const bindings = declaration.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) {
        if ((item.propertyName?.text ?? item.name.text) === 'prisma') values.add(item.name.text);
      }
    }
    prismaValuesBySource.set(context, values);
    return values;
  }
  function nameParts(name: ts.EntityName): string[] {
    return ts.isIdentifier(name) ? [name.text] : [...nameParts(name.left), name.right.text];
  }
  function explicitPick(node: ts.Node, context: ts.SourceFile) {
    const parent = node.parent;
    if (!ts.isTypeReferenceNode(parent) || parent.typeName.getText(context) !== 'Pick' || parent.typeArguments?.[0] !== node) return false;
    const keys = parent.typeArguments[1];
    return !!keys && (ts.isLiteralTypeNode(keys) && ts.isStringLiteral(keys.literal) ||
      ts.isUnionTypeNode(keys) && keys.types.every(key => ts.isLiteralTypeNode(key) && ts.isStringLiteral(key.literal)));
  }
  function delegateModel(node: ts.TypeNode | undefined, context: ts.SourceFile, operation = false) {
    if (!node || !ts.isTypeQueryNode(node)) return;
    const parts = nameParts(node.exprName);
    if (!prismaValues(context).has(parts[0])) return;
    if (operation && !['findFirst', 'findUnique', 'findMany'].includes(parts.at(-1) ?? '')) return;
    const delegate = operation ? parts.at(-2) : parts.at(-1);
    return delegate ? delegateModels.get(delegate) : undefined;
  }
  function visit(node: ts.Node, context: ts.SourceFile) {
    const { imports, namespaces } = prismaBindings(context);
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName;
      const parts = nameParts(name);
      if (parts.length === 2 && namespaces.has(parts[0]) && parts[1].endsWith('GetPayload') && models.has(parts[1].replace(/GetPayload$/, ''))) {
        const model = parts[1].replace(/GetPayload$/, '');
        if (!hasExplicitRelations(model, node.typeArguments?.[0])) found.push(`${file}:${node.getText(context)}`);
      }
      if (parts.length === 2 && namespaces.has(parts[0]) && parts[1] === 'Result') {
        const model = delegateModel(node.typeArguments?.[0], context);
        if (model && !hasExplicitRelations(model, node.typeArguments?.[1])) found.push(`${file}:${node.getText(context)}`);
      }
      const model = ts.isIdentifier(name) ? imports.get(name.text)
        : ts.isIdentifier(name.left) && namespaces.has(name.left.text) && models.has(name.right.text) ? name.right.text : undefined;
      if (!model && ts.isIdentifier(name)) inspectType(context, name.text);
      // An explicit literal Pick is an allowlist; Omit/Partial/arrays/intersections are not.
      if (model && !explicitPick(node, context)) found.push(`${file}:${node.getText(context)}`);
    }
    if (ts.isTypeQueryNode(node) && delegateModel(node, context, true)) {
      const parent = node.parent;
      if (ts.isTypeReferenceNode(parent) && parent.typeName.getText(context) === 'ReturnType') found.push(`${file}:${node.getText(context)}`);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) &&
      node.argument.literal.text === '@prisma/client' && node.qualifier) {
      const parts = nameParts(node.qualifier);
      const model = parts.length === 1 && models.has(parts[0]) ? parts[0] : undefined;
      const payloadModel = parts.length === 2 && parts[0] === 'Prisma' && parts[1].endsWith('GetPayload') && models.has(parts[1].replace(/GetPayload$/, ''))
        ? parts[1].replace(/GetPayload$/, '') : undefined;
      if (model && !explicitPick(node, context)) found.push(`${file}:${node.getText(context)}`);
      if (payloadModel && !hasExplicitRelations(payloadModel, node.typeArguments?.[0])) found.push(`${file}:${node.getText(context)}`);
    }
    if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) inspectType(context, node.expression.text);
    ts.forEachChild(node, child => visit(child, context));
  }
  visit(source, source);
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
  expect(findings('fixture.tsx', `'use client'; interface Props { event: Pick<import('@prisma/client').Event, 'id' | 'name'> }`)).toEqual([]);
  expect(findings('fixture.tsx', `'use client'; interface Props { event: Omit<import('@prisma/client').Event, 'id'> }`)).toHaveLength(1);
});

it('follows local aliases, nested properties, transitive imports and re-exports in imported DTOs', () => {
  const client = `'use client'; import type { UnsafeDTO } from './dto'; interface Props { event: UnsafeDTO }`;
  for (const declaration of ['Row', '{ event: Row }', '{ events: Row[] }']) {
    const sources: Record<string, string> = {
      'dto.ts': `import type { Event } from '@prisma/client'; type Row = Event; export type UnsafeDTO = ${declaration};`,
    };
    expect(findings('fixture.tsx', client, path => sources[path])).toEqual(['fixture.tsx:Event']);
  }
  const sources: Record<string, string> = {
    'dto.ts': `import type { Row as LocalRow } from './nested/barrel'; export interface UnsafeDTO { event: LocalRow }`,
    'nested/barrel.ts': `export { Row } from './row';`,
    'nested/row.ts': `import type { Event } from '@prisma/client'; export type Row = Event;`,
  };
  expect(findings('fixture.tsx', client, path => sources[path])).toEqual(['fixture.tsx:Event']);
  sources['nested/row.ts'] = `export { Event as Row } from '@prisma/client';`;
  expect(findings('fixture.tsx', client, path => sources[path])).toEqual(['fixture.tsx:Row']);
  sources['nested/row.ts'] = `import type { Event } from '@prisma/client'; export interface Row extends Event {}`;
  expect(findings('fixture.tsx', client, path => sources[path])).toEqual(['fixture.tsx:Event']);
});

it('terminates cyclic DTO imports while inspecting their model properties and accepts explicit DTOs', () => {
  const client = `'use client'; import type { DTO } from './dto'; interface Props { event: DTO }`;
  const sources: Record<string, string> = {
    'dto.ts': `import type { Other } from './nested/other'; export interface DTO { next?: Other }`,
    'nested/other.ts': `import type { DTO } from '../dto'; import type { Event } from '@prisma/client'; export interface Other { next?: DTO; event: Event }`,
  };
  expect(findings('fixture.tsx', client, path => sources[path])).toEqual(['fixture.tsx:Event']);
  sources['nested/other.ts'] = `import type { DTO } from '../dto'; import type { Event } from '@prisma/client'; type Unused = Event; export interface Other { next?: DTO; event: Pick<Event, 'id' | 'name'> }`;
  expect(findings('fixture.tsx', client, path => sources[path])).toEqual([]);
});

it('rejects Prisma payload types with implicit whole rows and accepts explicit selects', () => {
  const source = (query: string) => `'use client'; import type { Prisma } from '@prisma/client'; type DTO = Prisma.EventGetPayload<${query}>;`;
  expect(findings('fixture.tsx', source('{}'))).toHaveLength(1);
  expect(findings('fixture.tsx', source('{ include: { venue: true } }'))).toHaveLength(1);
  expect(findings('fixture.tsx', source('{ select: { id: true; name: true } }'))).toEqual([]);

  const inline = (query: string) => `'use client'; type DTO = import('@prisma/client').Prisma.EventGetPayload<${query}>;`;
  expect(findings('fixture.tsx', inline('{}'))).toHaveLength(1);
  expect(findings('fixture.tsx', inline('{ include: { venue: true } }'))).toHaveLength(1);
  expect(findings('fixture.tsx', inline('{ select: { id: true; name: true } }'))).toEqual([]);
});

it('rejects delegate return and Prisma Result helpers that imply whole rows', () => {
  const delegate = (type: string) => `'use client'; import { prisma } from '@/lib/db'; import type { Prisma } from '@prisma/client'; type DTO = ${type};`;
  expect(findings('fixture.tsx', delegate('Awaited<ReturnType<typeof prisma.event.findFirst>>'))).toHaveLength(1);
  expect(findings('fixture.tsx', delegate("Prisma.Result<typeof prisma.event, {}, 'findFirst'>"))).toHaveLength(1);
  expect(findings('fixture.tsx', delegate("Prisma.Result<typeof prisma.event, Prisma.Args<typeof prisma.event, 'findFirst'>, 'findFirst'>"))).toHaveLength(1);
  expect(findings('fixture.tsx', delegate("Prisma.Result<typeof prisma.event, { select: { id: true; name: true } }, 'findFirst'>"))).toEqual([]);
  // Prisma.Args describes query input rather than a returned row, so it is safe by itself.
  expect(findings('fixture.tsx', delegate("Prisma.Args<typeof prisma.event, 'findFirst'>"))).toEqual([]);
});

it('rejects model arguments and wrappers that retain non-allowlisted columns', () => {
  const source = (type: string) => `'use client'; import type { Event } from '@prisma/client'; type Envelope<T> = { data: T }; type DTO = ${type};`;
  expect(findings('fixture.tsx', source('Envelope<Event>'))).toEqual(['fixture.tsx:Event']);
  expect(findings('fixture.tsx', source("Pick<Event, 'id'> & Omit<Event, 'id'>"))).toEqual(['fixture.tsx:Event']);
  expect(findings('fixture.tsx', source("Pick<Event, 'id' | 'name'> & { label: string }"))).toEqual([]);
});

it('rejects whole relations at every depth of an explicit Prisma select', () => {
  const source = (query: string) => `'use client'; import type { Prisma } from '@prisma/client'; type DTO = Prisma.EventGetPayload<${query}>;`;
  for (const query of [
    '{ select: { id: true; venue: true } }',
    '{ select: { venue: { include: { rooms: true } } } }',
    '{ select: { venue: { select: { id: true; rooms: true } } } }',
    '{ select: { sessions: { select: { id: true; virtualSession: true } } } }',
    '{ select: { sessions: { select: { room: true; track: true } } } }',
  ]) expect(findings('fixture.tsx', source(query))).toHaveLength(1);
  for (const query of [
    '{ select: { id: true; features: true; venue: false } }',
    '{ select: { venue: { select: { name: true; rooms: { select: { name: true } } } } } }',
    '{ select: { sessions: { select: { virtualSession: { select: { status: true } }; room: { select: { name: true } }; track: { select: { name: true } } } } } }',
  ]) expect(findings('fixture.tsx', source(query))).toEqual([]);
});
