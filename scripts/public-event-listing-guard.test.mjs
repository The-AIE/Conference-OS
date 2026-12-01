/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { EVENT_READER_EXCEPTIONS, unguardedEventReads, listingPredicateSpreads, inspectPublicEventSource, scanPublicEventFiles, publicEventSourcePaths } from './public-event-listing-guard.mjs';

const page = 'src/app/(public)/new-index/page.tsx';
const unsafe = 'prisma.event.findMany({ where: { status: "PUBLISHED" } });';
test('caps findings and input size before building unbounded diagnostics (#528)', { timeout: 30_000 }, () => {
  assert.throws(() => unguardedEventReads(page, unsafe.repeat(101)), /finding limit/);
  assert.throws(() => listingPredicateSpreads(page, ' '.repeat(1_048_577)), /source limit/);
});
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
  assert.deepEqual(repositoryFindings().unguarded, []);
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
  assert.deepEqual(repositoryFindings().spreads, []);
});

// Cache only the bounded scalar report, never file contents or parsed trees.
let repositoryReport;
function repositoryFindings() {
  return repositoryReport ??= scanPublicEventFiles(publicEventSourcePaths());
}
test('reads files once and bounds traversal, enumeration and aggregate findings (#528)', { timeout: 30_000 }, () => {
  assert.throws(() => [...publicEventSourcePaths('src', { entries: 0 })], /entries limit/);
  const reads = [];
  const source = (path) => { reads.push(path); return unsafe; };
  assert.deepEqual(scanPublicEventFiles([page, page], source), { unguarded: [`${page}:1`], spreads: [] });
  assert.deepEqual(reads, [page]);
  assert.throws(() => scanPublicEventFiles([page, page], source, { files: 1 }), /files limit/);
  assert.throws(() => scanPublicEventFiles([page], () => ' '.repeat(8_388_609)), /bytes limit/);
  assert.throws(() => inspectPublicEventSource(page, unsafe, { source: 1000, nodes: 2, finding: 100 }), /nodes limit/);
  assert.throws(() => scanPublicEventFiles([page, page + '.tsx'], source, { finding: 1 }), /finding limit/);
  assert.deepEqual(scanPublicEventFiles(['src/lib/unrelated.ts'], () => unsafe), { unguarded: [], spreads: [] });
  const collision = 'const where = {...publicEventListingWhere(), AND: []}';
  assert.deepEqual(scanPublicEventFiles(['src/lib/unrelated.ts'], () => collision).spreads, ['src/lib/unrelated.ts:1']);
  assert.throws(() => listingPredicateSpreads(page, (collision + ';').repeat(101)), /finding limit/);
});
test('streams TypeScript files in nested directories without following symlinks (#528)', { timeout: 30_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'public-event-guard-'));
  try {
    mkdirSync(join(root, 'nested'));
    for (const path of ['reader.ts', 'component.tsx', 'ignored.js', 'nested/reader.ts']) writeFileSync(join(root, path), '');
    symlinkSync(root, join(root, 'nested/loop'));
    let files;
    assert.doesNotThrow(() => { files = [...publicEventSourcePaths(root)].map((path) => relative(root, path)).sort(); });
    assert.deepEqual(files, ['component.tsx', 'nested/reader.ts', 'reader.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
