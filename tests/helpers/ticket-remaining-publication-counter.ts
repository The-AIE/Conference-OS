/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import ts from 'typescript';
import { sourceChecker } from '../../scripts/module-dependencies.mjs';
export function executableInvalidationCalls(contents: string): Array<{ start: number; end: number }> {
  const source = ts.createSourceFile('publication.ts', contents, ts.ScriptTarget.Latest, true);
  const calls: Array<{ start: number; end: number }> = [];
  const checker = sourceChecker(source);
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const namespace = ts.isPropertyAccessExpression(callee) && callee.name.text === 'invalidatePublicTicketRemainingCounts';
      const name = namespace ? callee.expression : callee;
      if (ts.isIdentifier(name) && checker.getSymbolAtLocation(name)?.declarations?.some(declaration => {
        const imported = ts.findAncestor(declaration, ts.isImportDeclaration);
        return imported && !imported.importClause?.isTypeOnly && ts.isStringLiteral(imported.moduleSpecifier) &&
          imported.moduleSpecifier.text.endsWith('/public-ticket-remaining-cache') &&
          (namespace ? ts.isNamespaceImport(declaration) : ts.isImportSpecifier(declaration) && !declaration.isTypeOnly &&
            (declaration.propertyName ?? declaration.name).text === 'invalidatePublicTicketRemainingCounts');
      })) calls.push({ start: node.getStart(source), end: node.end });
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
  ['src/lib/inventory/index.ts', 3, 'minimum'],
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
export function publicationContractSatisfied(contents: string, [, count]: typeof requiredInvocations[number]): boolean {
  return executableInvalidationCount(contents) >= count;
}
