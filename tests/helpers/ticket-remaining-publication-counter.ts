/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import ts from 'typescript';

export function executableInvalidationCalls(contents: string): Array<{ start: number; end: number }> {
  const source = ts.createSourceFile('publication.ts', contents, ts.ScriptTarget.Latest, true);
  const calls: Array<{ start: number; end: number }> = [];
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
        node.expression.text === 'invalidatePublicTicketRemainingCounts') {
      calls.push({ start: node.getStart(source), end: node.end });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return calls;
}

export function executableInvalidationCount(contents: string): number {
  return executableInvalidationCalls(contents).length;
}

export const requiredInvocations = [
  ['src/lib/inventory/index.ts', 3, 'exact'],
  ['src/app/(admin)/organizer/events/[slug]/tickets/actions/_shared.ts', 1, 'minimum'],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts', 4, 'minimum'],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/details.ts', 1, 'minimum'],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', 3, 'minimum'],
  ['src/app/api/checkout/route.ts', 1, 'minimum'],
  ['src/app/api/checkout/group/route.ts', 1, 'minimum'],
  ['src/app/api/webhooks/stripe/route.ts', 2, 'minimum'],
  ['src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts', 3, 'minimum'],
  ['src/lib/eventbrite/write.ts', 1, 'minimum'],
  ['src/app/api/v1/events/[slug]/route.ts', 1, 'minimum'],
  ['src/lib/mcp-tools/handlers/events.ts', 1, 'minimum'],
] as const;

export function publicationContractSatisfied(contents: string, [, count, policy]: typeof requiredInvocations[number]): boolean {
  const actual = executableInvalidationCount(contents);
  return policy === 'exact' ? actual === count : actual >= count;
}
