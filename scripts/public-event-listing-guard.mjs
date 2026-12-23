/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import ts from 'typescript';
import { opendirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Exact site-wide exceptions: these reads serve a caller's own rows or resolve a
// supplied host/slug, rather than discover events. Event-prefix routes are scoped.
export const EVENT_READER_EXCEPTIONS = {
  'src/app/(public)/profile/[[...user-profile]]/page.tsx': 'Authenticated registrations owned by the viewer',
  'src/app/(public)/checkin/[eventSlug]/page.tsx': 'Authenticated staff or explicit demo event',
  'src/app/(public)/demo-preview/page.tsx': 'Explicit slug; demo visibility checked before rendering',
  'src/app/api/public/custom-domain/route.ts': 'Exact host routing; target event access handled separately in #561',
  'src/app/api/public/contact/route.ts': 'Persists inbound support against configured event; returns no event data',
};

const LIMITS = { entries: 20_000, files: 4000, bytes: 8_388_608, source: 1_048_576, nodes: 200_000, finding: 100 };
function withinLimit(count, kind, limits = LIMITS) {
  if (count > limits[kind]) throw new Error(`Public event guard ${kind} limit exceeded (${limits[kind]})`);
}
const EXTRA_READERS = new Set([
  'src/lib/terms-acceptance.ts', 'src/lib/legal-documents-db.ts', 'src/lib/homepage-data.ts',
  'src/lib/homepage-campaign-server.ts', 'src/lib/public-ticket-remaining.ts',
  'src/components/homepage/tickets.tsx', 'src/components/homepage/program-days.tsx',
  'src/components/homepage/session-library-config.ts',
]);
function siteWideReader(path) {
  return path.startsWith('src/app/(public)/') || path.startsWith('src/app/api/public/') || EXTRA_READERS.has(path);
}

/** Stream directory entries without recursion, following no symbolic links. */
export function* publicEventSourcePaths(root = 'src', limits = LIMITS) {
  const pending = [root];
  let entries = 0;
  while (pending.length) {
    const directory = opendirSync(pending.pop());
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        withinLimit(++entries, 'entries', limits);
        const path = join(directory.path, entry.name);
        if (entry.isDirectory()) pending.push(path);
        else if (entry.isFile() && /\.tsx?$/.test(entry.name)) yield path;
      }
    } finally { directory.closeSync(); }
  }
}

/** One bounded traversal per file; only scalar findings escape the AST's lifetime. */
export function inspectPublicEventSource(path, source, limits = LIMITS) {
  withinLimit(Buffer.byteLength(source), 'source', limits);
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const pending = [file], reads = [], calls = [], unguarded = [], spreads = [];
  let nodes = 1;
  const exempt = path.startsWith('src/app/(public)/events/[eventSlug]/') || Object.hasOwn(EVENT_READER_EXCEPTIONS, path);
  const report = (target, line) => {
    withinLimit(unguarded.length + spreads.length + 1, 'finding', limits);
    target.push(line);
  };
  // forEachChild visits syntax children only, never parent pointers. A flipped
  // detector cannot change traversal or turn it into recursive parent walking.
  while (pending.length) {
    const node = pending.pop();
    ts.forEachChild(node, (child) => {
      withinLimit(++nodes, 'nodes', limits);
      pending.push(child);
    });
    const listingCall = ts.isCallExpression(node) && node.expression.getText(file) === 'publicEventListingWhere';
    if (listingCall) calls.push(node.pos);
    const eventRead = ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && /^(findMany|findFirst|findUnique|count|aggregate|groupBy)(OrThrow)?$/.test(node.expression.name.text)
      && ts.isPropertyAccessExpression(node.expression.expression)
      && node.expression.expression.name.text === 'event';
    const featuredRead = ts.isPropertyAssignment(node) && node.name.getText(file) === 'featuredEvent'
      && ts.isPropertyAssignment(node.parent.parent)
      && ['select', 'include'].includes(node.parent.parent.name.getText(file));
    if (!exempt && (eventRead || featuredRead)) {
      reads.push({ start: node.pos, end: node.end, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    }
    if (ts.isSpreadAssignment(node) && ts.isCallExpression(node.expression)
      && node.expression.expression.getText(file) === 'publicEventListingWhere'
      && node.parent.properties.some((other) => other !== node && (ts.isSpreadAssignment(other)
        || (other.name && (ts.isComputedPropertyName(other.name)
          || ['AND', 'OR', 'NOT'].includes(other.name.getText(file).replace(/['"]/g, ''))))))) {
      report(spreads, file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
  }
  for (const read of reads) {
    if (!calls.some((pos) => pos >= read.start && pos < read.end)) report(unguarded, read.line);
  }
  return { unguarded: unguarded.sort((a, b) => a - b), spreads: spreads.sort((a, b) => a - b) };
}
export function unguardedEventReads(path, source) {
  return inspectPublicEventSource(path, source).unguarded;
}
export function listingPredicateSpreads(path, source) {
  return inspectPublicEventSource(path, source).spreads;
}

/** Read each unique source once; retain neither source text nor ASTs between files. */
export function scanPublicEventFiles(paths, readSource = (path) => {
  withinLimit(statSync(path).size, 'bytes');
  return readFileSync(path, 'utf8');
}, overrides = {}) {
  const limits = { ...LIMITS, ...overrides }, seen = new Set(), result = { unguarded: [], spreads: [] };
  let files = 0;
  for (const path of paths) {
    withinLimit(++files, 'files', limits);
    if (seen.has(path)) continue;
    seen.add(path);
    const source = readSource(path);
    withinLimit(Buffer.byteLength(source), 'bytes', limits);
    // Files without the helper cannot spread it. Only declared reader paths
    // need the separate missing-predicate check. No AST cache is retained.
    if (!siteWideReader(path) && !source.includes('publicEventListingWhere')) continue;
    const findings = inspectPublicEventSource(path, source, limits);
    for (const kind of ['unguarded', 'spreads']) {
      if (kind === 'unguarded' && !siteWideReader(path)) continue;
      for (const line of findings[kind]) {
        withinLimit(result.unguarded.length + result.spreads.length + 1, 'finding', limits);
        result[kind].push(`${path}:${line}`);
      }
    }
  }
  return result;
}
