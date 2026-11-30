/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Checker-based guard; coverage and runtime/type-erasure limits are documented in
 * scripts/public-client-model-guard.ts. Exceptions remain exact path:model entries.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
// Checker programs load the generated Prisma graph; allow cold CI workers time to resolve it.
vi.setConfig({ testTimeout: 30_000 });
import { createGuard, findings } from '../../scripts/public-client-model-guard';
import { privateColumns } from '../../scripts/public-row-contract';
const models = new Set(Object.keys(privateColumns));
const exceptions: Record<string, string> = {};
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}
function unallowed(entries: string[], allowlist: Record<string, string>) {
  return entries.filter(entry => entry.endsWith(':unresolved-type') || !Object.hasOwn(allowlist, entry) || !allowlist[entry].trim());
}
it('public client components never declare whole Prisma model types', () => {
  const paths = files('src/app/(public)');
  const scan = createGuard(paths);
  const all = paths.flatMap(scan);
  expect(unallowed(all, exceptions)).toEqual([]);
  expect(Object.keys(exceptions).filter(entry => !all.includes(entry))).toEqual([]);
}, 120_000);
it.each([...models])('rejects whole %s props, aliases, arrays, and broad wrappers', model => {
  for (const type of ['Row', 'Row[]', 'Array<Row>', "Omit<Row, 'id'>", 'Partial<Row>', 'Row & { extra: string }']) {
    expect(findings('fixture.tsx', `'use client'; import type { ${model} as Row } from '@prisma/client'; type Alias = ${type}; interface Props { row: Alias }`), `${model} ${type}`).toEqual([`fixture.tsx:${model}`]);
  }
});
it('rejects namespace types and permits only explicit literal Pick DTOs', () => {
  expect(findings('fixture.tsx', `'use client'; import * as DB from '@prisma/client'; interface Props { event: DB.Event }`)).toEqual(['fixture.tsx:Event']);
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
  expect(findings('fixture.tsx', `'use client'; import type { UnsafeDTO } from './dto'; interface Props { event: UnsafeDTO }`, { 'dto.ts': `import type { Event } from '@prisma/client'; export type UnsafeDTO = Event;` })).toEqual(['fixture.tsx:Event']);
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
    expect(findings('fixture.tsx', client, sources)).toEqual(['fixture.tsx:Event']);
  }
  const sources: Record<string, string> = {
    'dto.ts': `import type { Row as LocalRow } from './nested/barrel'; export interface UnsafeDTO { event: LocalRow }`,
    'nested/barrel.ts': `export { Row } from './row';`,
    'nested/row.ts': `import type { Event } from '@prisma/client'; export type Row = Event;`,
  };
  expect(findings('fixture.tsx', client, sources)).toEqual(['fixture.tsx:Event']);
  sources['nested/row.ts'] = `export { Event as Row } from '@prisma/client';`;
  expect(findings('fixture.tsx', client, sources)).toEqual(['fixture.tsx:Event']);
  sources['nested/row.ts'] = `import type { Event } from '@prisma/client'; export interface Row extends Event {}`;
  expect(findings('fixture.tsx', client, sources)).toEqual(['fixture.tsx:Event']);
});

it('terminates cyclic DTO imports while inspecting their model properties and accepts explicit DTOs', () => {
  const client = `'use client'; import type { DTO } from './dto'; interface Props { event: DTO }`;
  const sources: Record<string, string> = {
    'dto.ts': `import type { Other } from './nested/other'; export interface DTO { next?: Other }`,
    'nested/other.ts': `import type { DTO } from '../dto'; import type { Event } from '@prisma/client'; export interface Other { next?: DTO; event: Event }`,
  };
  expect(findings('fixture.tsx', client, sources)).toEqual(['fixture.tsx:Event']);
  sources['nested/other.ts'] = `import type { DTO } from '../dto'; import type { Event } from '@prisma/client'; type Unused = Event; export interface Other { next?: DTO; event: Pick<Event, 'id' | 'name'> }`;
  expect(findings('fixture.tsx', client, sources)).toEqual([]);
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


it('rejects resolved namespace inheritance and throwing delegate returns', () => {
  // This generated namespace has no Event member: reject its unresolved type explicitly.
  expect(findings('fixture.tsx', `'use client'; interface Props { event: import('@prisma/client').Prisma.Event }`)).toEqual(['fixture.tsx:unresolved-type']);
  expect(unallowed(['fixture.tsx:unresolved-type'], { 'fixture.tsx:unresolved-type': 'Cannot exempt an unresolved type.' })).toEqual(['fixture.tsx:unresolved-type']);
  for (const declaration of [
    "interface Props extends DB.Event {}",
    "interface Props { event: Awaited<ReturnType<typeof prisma.event.findFirstOrThrow>> }",
    "interface Props { event: Awaited<ReturnType<typeof prisma.event.findUniqueOrThrow>> }",
  ]) expect(findings('fixture.tsx', `'use client'; import * as DB from '@prisma/client'; import { prisma } from '@/lib/db'; ${declaration}`), declaration).toHaveLength(1);
});


it('resolves inferred returns, computed delegate calls and structurally copied private columns', () => {
  const sources = { 'dto.ts': `import { prisma } from '@/lib/db'; export async function load() { return prisma.event['findUniqueOrThrow']({ where: { id: 'fixture' } }); }` };
  expect(findings('fixture.tsx', `'use client'; import { load } from './dto'; export default function Client(props: { deep: Array<{ row: Awaited<ReturnType<typeof load>> }> }) { return null; }`, sources)).toEqual(['fixture.tsx:Event']);
  expect(findings('fixture.tsx', `'use client'; import type { Event } from '@prisma/client'; type PrivateCopy = Pick<Event, ${privateColumns.Event.map(field => JSON.stringify(field)).join(' | ')}>; interface Props { nested: Record<string, PrivateCopy> }`)).toEqual(['fixture.tsx:Event']);
  expect(findings('fixture.tsx', `'use client'; import type { Event } from '@prisma/client'; export default function Client(props: { promise: Promise<Event> }) { return null; }`)).toEqual(['fixture.tsx:Event']);
});


it('resolves contextual React component props without a named Props declaration', () => {
  const overlays = Object.fromEntries([
    "const Client: React.FC<{ row: Event }> = () => null;",
    "const Client = React.memo((props: { row: Event }) => null);",
    "const Client = React.forwardRef<HTMLDivElement, { row: Event }>(() => null);",
    "class Client extends React.Component<{ row: Event }> { render() { return null; } }",
  ].map((declaration, index) => [`component-${index}.tsx`, `'use client'; import * as React from 'react'; import type { Event } from '@prisma/client'; ${declaration}; export default Client;`]));
  const scan = createGuard(Object.keys(overlays), overlays);
  for (const file of Object.keys(overlays)) expect(scan(file)).toEqual([`${file}:Event`]);
});
