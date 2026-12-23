/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';
import { createGuard } from '../../scripts/public-client-model-guard';
import { publicColumns } from '../../scripts/public-row-contract';

// One Program keeps the CI mutation executor practical while exercising the same
// generated Prisma types and tsconfig as the full guard regression suite.
it('distinguishes public DTOs from resolved namespace and throwing-delegate props', () => {
  const sources = {
    'namespace.tsx': `'use client'; import * as DB from '@prisma/client'; interface Props extends DB.Event {} export default function Client(props: Props) { return null; }`,
    'throwing.tsx': `'use client'; import { prisma } from '@/lib/db'; export default function Client(props: { nested: Array<{ row: Awaited<ReturnType<typeof prisma.event.findUniqueOrThrow>> }> }) { return null; }`,
    'safe.tsx': `'use client'; import type { Event } from '@prisma/client'; export default function Client(props: { row: Pick<Event, 'id' | 'name'> }) { return null; }`,
    'server.tsx': `import type { Event } from '@prisma/client'; export default function Server(props: { row: Event }) { return null; }`,
'unresolved.tsx': `'use client'; interface Props { row: import('@prisma/client').Prisma.Event }`,
'missing-name.tsx': `'use client'; interface Props { row: MissingRow }`,
'missing-member.tsx': `'use client'; import type { MissingRow } from '@prisma/client'; interface Props { row: MissingRow }`,
'missing-module.tsx': `'use client'; import type { Row } from './missing-row-module'; interface Props { row: Row }`,
    'constraint.tsx': `'use client'; import type { Event } from '@prisma/client'; export default function Client<T extends Event>(props: { row: T }) { return null; }`,
    'default.tsx': `'use client'; import type { Event } from '@prisma/client'; export default function Client<T = Event>(props: { row: T }) { return null; }`,
    'component.tsx': `import type { Event } from '@prisma/client'; import * as React from 'react'; export default function Client(props: { row: Event }) { return null; } export { Client }; export class ClassClient extends React.Component<{ row: Event }> { render() { return null; } }`,
    'class-default.tsx': `'use client'; import { ClassClient } from './component'; export default ClassClient;`,
    'default-export.tsx': `'use client'; export { default } from './component';`,
    'named-export.tsx': `'use client'; export { Client } from './component';`,
    'star-export.tsx': `'use client'; export * from './component';`,
  };
  const scan = createGuard(Object.keys(sources), sources);
  expect(scan('namespace.tsx')).toEqual(['namespace.tsx:Event']);
  expect(scan('throwing.tsx')).toEqual(['throwing.tsx:Event']);
  expect(scan('safe.tsx')).toEqual([]);
  expect(scan('server.tsx')).toEqual([]);
expect(scan('unresolved.tsx')).toEqual(['unresolved.tsx:unresolved-type']);
for (const file of ['missing-name.tsx', 'missing-member.tsx', 'missing-module.tsx']) expect(scan(file)).toEqual([`${file}:unresolved-type`]);
  for (const file of ['constraint', 'default', 'default-export', 'named-export', 'star-export', 'class-default']) {
    expect(scan(`${file}.tsx`)).toEqual([`${file}.tsx:Event`]);
  }
}, 60_000);

it('denies every generated model without a public policy and each selected column', () => {
  const models = Object.values(Prisma.ModelName).filter(model => !Object.hasOwn(publicColumns, model));
  const sources = Object.fromEntries(models.flatMap(model => {
    const fields = Object.keys(Prisma[`${model}ScalarFieldEnum` as keyof typeof Prisma]);
    return ['Row', ...fields.map(field => `Pick<Row, '${field}'>`)].map((type, index) => [
      `unlisted-${model}-${index}.tsx`, `'use client'; import type { ${model} as Row } from '@prisma/client'; interface Props { row: ${type} }`,
    ]);
  }));
  const scan = createGuard(Object.keys(sources), sources);
  for (const file of Object.keys(sources)) expect(scan(file), file).toEqual([`${file}:${file.split('-')[1]}`]);
}, 120_000);

it('discovers future models from generated metadata without a public policy entry', () => {
  const metadata: Record<string, string> = Prisma.ModelName;
  metadata.FutureBoundaryModel = 'FutureBoundaryModel';
  try {
    const sources = {
      'src/shims/prisma-client.ts': readFileSync('src/shims/prisma-client.ts', 'utf8') + '\nexport type FutureBoundaryModel = { futurePrivateValue: string; futureCount: number };',
      'future-row.tsx': "'use client'; export interface Props { row: import('@prisma/client').FutureBoundaryModel }",
      'future-column.tsx': "'use client'; export interface Props { row: Pick<import('@prisma/client').FutureBoundaryModel, 'futureCount'> }",
      'future-safe.tsx': "'use client'; export interface Props { row: { label: string } }",
    };
    const scan = createGuard(Object.keys(sources), sources);
    for (const file of ['future-row.tsx', 'future-column.tsx']) expect(scan(file)).toEqual([`${file}:FutureBoundaryModel`]);
    expect(scan('future-safe.tsx')).toEqual([]);
  } finally {
    delete metadata.FutureBoundaryModel;
  }
}, 60_000);

it('traverses every generic reference including callable containers and accepts public elements', () => {
  const wrappers = ['Map<string, ROW>', 'Map<ROW, string>', 'ReadonlyMap<string, ROW>', 'Set<ROW>', 'ReadonlySet<ROW>',
    'Record<string, ROW>', 'Promise<ROW>', 'ReadonlyArray<ROW>', 'Box<ROW>', 'Callable<ROW>', 'Alias<ROW>', 'Callback<ROW>', 'Map<string, Set<Box<ROW>>>'];
  const sources = Object.fromEntries(wrappers.flatMap((wrapper, index) => ['unsafe', 'safe'].map(mode => [
    `${mode}-${index}.tsx`, `'use client'; import type { Event } from '@prisma/client'; interface Box<T> { get(): T } interface Callable<T> { (): T } type Alias<T> = { get(): T }; type Callback<T> = () => T; interface Props { rows: ${wrapper.replace('ROW', mode === 'unsafe' ? 'Event' : "Pick<Event, 'id' | 'name'>")} }`,
  ])));
  const scan = createGuard(Object.keys(sources), sources);
  for (const [index, wrapper] of wrappers.entries()) {
    expect(scan(`unsafe-${index}.tsx`), wrapper).toEqual([`unsafe-${index}.tsx:Event`]);
    expect(scan(`safe-${index}.tsx`), wrapper).toEqual([]);
  }
}, 60_000);

it('denies unlisted model payloads and explicit indexed columns through imported aliases', () => {
  const sources = {
    'column-dto.ts': "import type { ApiKey } from '@prisma/client'; export type Column = ApiKey['id']; export interface DTO { value: Column }",
    'column-client.tsx': "'use client'; import type { DTO } from './column-dto'; interface Props { row: DTO }",
    'column-direct.tsx': "'use client'; import type { ApiKey } from '@prisma/client'; interface Props { value: ApiKey['keyHash'] }",
    'column-payload.tsx': "'use client'; import type { Prisma } from '@prisma/client'; interface Props { row: Prisma.ApiKeyGetPayload<{ select: { id: true } }> }",
    'column-safe.tsx': "'use client'; import type { Event, ApiKey } from '@prisma/client'; interface Props { value: Event['id']; empty: Pick<ApiKey, never> }",
  };
  const scan = createGuard(Object.keys(sources), sources);
  for (const file of ['column-client.tsx', 'column-direct.tsx', 'column-payload.tsx']) expect(scan(file)).toEqual([`${file}:ApiKey`]);
  expect(scan('column-safe.tsx')).toEqual([]);
}, 60_000);

it.each([
  ['requested shapes', ['Readonly<ApiKey>', 'Partial<ApiKey>', 'Omit<ApiKey, never>', 'ApiKey & { tag: string }', '{ [K in keyof ApiKey]: ApiKey[K] }', 'Map<string, Event>', 'Set<Registration>', 'Record<string, Venue>', 'Record<string, ApiKey>', 'Promise<Event>', 'ValueBox<Event>', 'ValueAlias<Event>', '[Event, string]', 'Event | null']],
  ['mapped containers', ['Readonly<Map<string, ApiKey>>', 'KeyMap<ApiKey>', 'Partial<Set<Registration>>', 'Bag<Registration>', 'Required<Map<string, Event>>', 'Omit<Map<string, Event>, never>']],
  ['inline intersections', ['Map<string, ApiKey> & { tag: string }', 'Set<Registration> & { tag: string }']],
])('rejects whole rows in %s while preserving public projections', (_label, types) => {
  const safe = ["Pick<Event, 'id' | 'name'>", "Readonly<Pick<Event, 'id' | 'name'>>", "Readonly<Map<string, Pick<Event, 'id' | 'name'>>>", "Map<string, Pick<Event, 'id'>> & { tag: string }"];
  const sources = Object.fromEntries([...types, ...safe].map((type, index) => [
    `wrapped-${index}.tsx`, `'use client'; import type { Event, ApiKey, Registration, Venue } from '@prisma/client'; type KeyMap<T> = Readonly<Map<string, T>>; type Bag<T> = Partial<Set<T>>; interface ValueBox<T> { value: T } type ValueAlias<T> = { value: T }; interface Props { row: ${type} }`,
  ]));
  const scan = createGuard(Object.keys(sources), sources);
  for (const [index, type] of [...types, ...safe].entries()) {
    const file = `wrapped-${index}.tsx`;
    expect(scan(file), type).toEqual(index < types.length ? [`${file}:${type.includes('ApiKey') ? 'ApiKey' : type.includes('Registration') ? 'Registration' : type.includes('Venue') ? 'Venue' : 'Event'}`] : []);
  }
}, 60_000);
