/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { createGuard } from '../../scripts/public-client-model-guard';

// One Program keeps the CI mutation executor practical while exercising the same
// generated Prisma types and tsconfig as the full guard regression suite.
it('distinguishes public DTOs from resolved namespace and throwing-delegate props', () => {
  const sources = {
    'namespace.tsx': `'use client'; import * as DB from '@prisma/client'; interface Props extends DB.Event {} export default function Client(props: Props) { return null; }`,
    'throwing.tsx': `'use client'; import { prisma } from '@/lib/db'; export default function Client(props: { nested: Array<{ row: Awaited<ReturnType<typeof prisma.event.findUniqueOrThrow>> }> }) { return null; }`,
    'safe.tsx': `'use client'; import type { Event } from '@prisma/client'; export default function Client(props: { row: Pick<Event, 'id' | 'name'> }) { return null; }`,
    'server.tsx': `import type { Event } from '@prisma/client'; export default function Server(props: { row: Event }) { return null; }`,
    'unresolved.tsx': `'use client'; interface Props { row: import('@prisma/client').Prisma.Event }`,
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
  for (const file of ['constraint', 'default', 'default-export', 'named-export', 'star-export', 'class-default']) {
    expect(scan(`${file}.tsx`)).toEqual([`${file}.tsx:Event`]);
  }
}, 60_000);
