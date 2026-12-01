/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVENT_READER_EXCEPTIONS, unguardedEventReads, listingPredicateSpreads } from './public-event-listing-guard.mjs';

const page = 'src/app/(public)/new-index/page.tsx';
const unsafe = 'prisma.event.findMany({ where: { status: "PUBLISHED" } });';
test('rejects every unfiltered Event read and nested featured lookup independently', { timeout: 30_000 }, () => {
  assert.deepEqual(unguardedEventReads(page, unsafe), [1]);
  assert.deepEqual(unguardedEventReads(page, 'const output = {featuredEvent: null};'), []);
  assert.deepEqual(unguardedEventReads(page, 'prisma.organization.findFirst({include:{featuredEvent:true}})'), [1]);
  assert.deepEqual(unguardedEventReads(page, 'prisma.event.findFirst({where: publicEventListingWhere()});\n' + unsafe), [2]);
  assert.deepEqual(unguardedEventReads(page, '// publicEventListingWhere()\n' + unsafe), [2]);
  assert.deepEqual(unguardedEventReads(page, 'prisma.event.findMany({where:publicEventListingWhere()})'), []);
  assert.deepEqual(unguardedEventReads(page, 'prisma.organization.findFirst({include:{featuredEvent:{where:publicEventListingWhere()}}})'), []);
});
test('exceptions are exact entries, not directory grants', { timeout: 30_000 }, () => {
  for (const path of Object.keys(EVENT_READER_EXCEPTIONS)) {
    assert.deepEqual(unguardedEventReads(path, unsafe), []);
    assert.deepEqual(unguardedEventReads(path.replace(/\.(tsx|ts)$/, '-new.$1'), unsafe), [1]);
  }
  assert.deepEqual(unguardedEventReads('src/app/(public)/events/[eventSlug]/page.tsx', unsafe), []);
  assert.deepEqual(unguardedEventReads('src/app/(public)/events/page.tsx', unsafe), [1]);
});
test('site-wide public pages and APIs use the shared listing predicate for Event reads', { timeout: 30_000 }, () => {
  function walk(path) {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name);
      return entry.isDirectory() ? walk(child) : /\.tsx?$/.test(child) ? [child] : [];
    });
  }
  const readers = ['src/app/(public)', 'src/app/api/public'].flatMap(walk).concat([
    'src/lib/terms-acceptance.ts', 'src/lib/legal-documents-db.ts', 'src/lib/homepage-data.ts',
    'src/lib/homepage-campaign-server.ts', 'src/lib/public-ticket-remaining.ts',
    'src/components/homepage/tickets.tsx', 'src/components/homepage/program-days.tsx',
    'src/components/homepage/session-library-config.ts',
  ]);
  const failures = readers.flatMap((path) =>
    unguardedEventReads(path, readFileSync(path, 'utf8')).map((line) => `${path}:${line}`));
  assert.deepEqual(failures, []);
});

test('listing conditions cannot be spread beside caller AND, OR, NOT, or conditional filters (#528)', { timeout: 30_000 }, () => {
  assert.deepEqual(listingPredicateSpreads(page, 'const where = { ...publicEventListingWhere(), status: "PUBLISHED" }'), []);
  for (const own of ['AND', "['AND']: []", "['A' + 'ND']: []", 'OR', 'NOT', 'AND: [{status: "PUBLISHED"}]', 'OR: [{name: "Match"}]', 'NOT: {status: "DRAFT"}', '...(past ? {AND: [{status: "COMPLETED"}]} : {})']) {
    for (const props of [`...publicEventListingWhere(), ${own}`, `${own}, ...publicEventListingWhere()`]) {
      assert.deepEqual(listingPredicateSpreads(page, `const where = {${props}}`), [1]);
    }
    assert.deepEqual(listingPredicateSpreads(page, `const where = {AND: [publicEventListingWhere(), {${own}}]}`), []);
  }
});

test('all source readers avoid listing spreads beside logical conditions (#528)', { timeout: 30_000 }, () => {
  function walk(path) {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name);
      return entry.isDirectory() ? walk(child) : /\.tsx?$/.test(child) ? [child] : [];
    });
  }
  assert.deepEqual(walk('src').flatMap((path) => listingPredicateSpreads(path, readFileSync(path, 'utf8'))
    .map((line) => `${path}:${line}`)), []);
});
