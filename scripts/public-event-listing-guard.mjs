/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import ts from 'typescript';

// Exact site-wide exceptions: these reads serve a caller's own rows or resolve a
// supplied host/slug, rather than discover events. Event-prefix routes are scoped.
export const EVENT_READER_EXCEPTIONS = {
  'src/app/(public)/profile/[[...user-profile]]/page.tsx': 'Authenticated registrations owned by the viewer',
  'src/app/(public)/checkin/[eventSlug]/page.tsx': 'Authenticated staff or explicit demo event',
  'src/app/(public)/demo-preview/page.tsx': 'Explicit slug; demo visibility checked before rendering',
  'src/app/api/public/custom-domain/route.ts': 'Exact host routing; target event access handled separately in #561',
  'src/app/api/public/contact/route.ts': 'Persists inbound support against configured event; returns no event data',
};

/** Inspect each Event read, including featured-event relation reads, independently. */
export function unguardedEventReads(path, source) {
  if (path.startsWith('src/app/(public)/events/[eventSlug]/')) return [];
  if (Object.hasOwn(EVENT_READER_EXCEPTIONS, path)) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const failures = [];
  function hasListingCall(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'publicEventListingWhere') return true;
    return ts.forEachChild(node, hasListingCall) ?? false;
  }
  function visit(node) {
    const eventRead = ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && /^(findMany|findFirst|findUnique|count|aggregate|groupBy)(OrThrow)?$/.test(node.expression.name.text)
      && ts.isPropertyAccessExpression(node.expression.expression)
      && node.expression.expression.name.text === 'event';
    const featuredRead = ts.isPropertyAssignment(node) && node.name.getText(file) === 'featuredEvent'
      && ts.isPropertyAssignment(node.parent.parent)
      && ['select', 'include'].includes(node.parent.parent.name.getText(file));
    if ((eventRead || featuredRead) && !hasListingCall(node)) {
      failures.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return failures;
}

/** Reject spreads that can overwrite listing conditions (including conditional spreads). */
export function listingPredicateSpreads(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const failures = [];
  function visit(node) {
    if (ts.isSpreadAssignment(node) && ts.isCallExpression(node.expression)
      && node.expression.expression.getText(file) === 'publicEventListingWhere'
      && node.parent.properties.some((other) => other !== node && (ts.isSpreadAssignment(other)
        || (other.name && (ts.isComputedPropertyName(other.name)
          || ['AND', 'OR', 'NOT'].includes(other.name.getText(file).replace(/['"]/g, ''))))))) {
      failures.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return failures;
}
