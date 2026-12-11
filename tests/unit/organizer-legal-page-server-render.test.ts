/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { serializeLegalDocument } from '@/app/(admin)/organizer/legal/legal-document-list';

const LEGAL_DIR = path.join(
  process.cwd(),
  'src/app/(admin)/organizer/legal'
);
const read = (file: string) => readFileSync(path.join(LEGAL_DIR, file), 'utf8');
const isClientModule = (source: string) =>
  /^\s*(?:\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(source);

describe('organizer legal page server render (#712)', () => {
  it('serializes a Prisma legal document row into plain client props', () => {
    expect(
      serializeLegalDocument({
        id: 'doc_1',
        title: 'Terms of Service',
        body: '## 1. Agreement',
        isPublished: true,
        effectiveDate: new Date('2026-12-10T00:00:00.000Z'),
        updatedAt: new Date('2026-12-10T15:30:00.000Z'),
      })
    ).toEqual({
      id: 'doc_1',
      title: 'Terms of Service',
      body: '## 1. Agreement',
      isPublished: true,
      effectiveDate: '2026-12-10',
      updatedAt: '2026-12-10T15:30:00.000Z',
    });
  });

  it('keeps a missing row and a missing effective date as null', () => {
    expect(serializeLegalDocument(null)).toBeNull();
    expect(
      serializeLegalDocument({
        id: 'doc_2',
        title: 'Refunds & Transfers',
        body: 'Body',
        isPublished: false,
        effectiveDate: null,
        updatedAt: new Date('2026-12-10T15:30:00.000Z'),
      })?.effectiveDate
    ).toBeNull();
  });

  it('never has the server page call a helper exported by a client module', () => {
    const page = read('page.tsx');
    expect(isClientModule(page)).toBe(false);

    // A Server Component may render a client module's default export, but a
    // named runtime import from one is a client reference and throws if called.
    const clientImports = [...page.matchAll(/import\s+([^;]+?)\s+from\s+'\.\/([^']+)'/g)]
      .map(([, clause, name]) => ({ clause, name }))
      .filter(({ name }) => existsSync(path.join(LEGAL_DIR, `${name}.tsx`)))
      .filter(({ name }) => isClientModule(read(`${name}.tsx`)));
    expect(clientImports.length).toBeGreaterThan(0);
    for (const { clause } of clientImports) {
      expect(clause).not.toMatch(/\{/);
    }

    expect(isClientModule(read('legal-document-list.ts'))).toBe(false);
    expect(read('legal-client.tsx')).not.toMatch(/export function serializeLegalDocument/);
  });
});
