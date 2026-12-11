/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import ts from 'typescript';
export function executableInvalidationCalls(contents: string): Array<{ start: number; end: number }> {
  const source = ts.createSourceFile('publication.ts', contents, ts.ScriptTarget.Latest, true);
  const calls: Array<{ start: number; end: number }> = [];
  const direct = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        !statement.moduleSpecifier.text.endsWith('/public-ticket-remaining-cache') || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) {
      if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'invalidatePublicTicketRemainingCounts') {
        direct.add(element.name.text);
      }
    }
  }
  function shadowed(node: ts.Node, name: string): boolean {
    for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
      if (ts.isFunctionLike(parent) && parent.parameters.some(parameter =>
        ts.isIdentifier(parameter.name) && parameter.name.text === name)) return true;
    }
    return false;
  }
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const directCall = ts.isIdentifier(callee) && direct.has(callee.text) && !shadowed(node, callee.text);
      const namespaceCall = ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'invalidatePublicTicketRemainingCounts' && ts.isIdentifier(callee.expression) &&
        namespaces.has(callee.expression.text) && !shadowed(node, callee.expression.text);
      if (directCall || namespaceCall) calls.push({ start: node.getStart(source), end: node.end });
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
  ['src/lib/inventory/index.ts', 3],
  ['src/app/(admin)/organizer/events/[slug]/tickets/actions/_shared.ts', 1],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts', 4],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/details.ts', 1],
  ['src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', 3],
  ['src/app/api/checkout/route.ts', 1],
  ['src/app/api/checkout/group/route.ts', 1],
  ['src/app/api/webhooks/stripe/route.ts', 2],
  ['src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts', 3],
  ['src/lib/eventbrite/write.ts', 1],
  ['src/app/api/v1/events/[slug]/route.ts', 1],
  ['src/lib/mcp-tools/handlers/events.ts', 1],
] as const;
export function publicationContractSatisfied(contents: string, [, count]: typeof requiredInvocations[number]): boolean {
  return executableInvalidationCount(contents) >= count;
}
