/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { FIXED_REQUEST_NOTES, isFixedRequestNote } from '@/lib/data-subject-rights/alias';

// Drift contract over every ledger note writer, including conditional branches.
// The source determines formats, never the allowlist. Nonliteral slots are
// sampled with a count; unknown free-text additions fail the closed allowlist.
it.each(['alias', 'requests', 'erase', 'erasure-orchestration', 'export', 'watchdog'])('enumerates every %s ledger note format', module => {
  const file = module === 'watchdog' ? 'src/inngest/data-subject-request-watchdog.ts' : `src/lib/data-subject-rights/${module}.ts`;
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const variables = new Map<string, ts.Expression>();
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !variables.has(node.name.text)) variables.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const formats = (node: ts.Expression): string[] => {
    if (ts.isParenthesizedExpression(node)) return formats(node.expression);
    if (ts.isAsExpression(node)) return formats(node.expression);
    if (ts.isIdentifier(node) && node.text === 'undefined') return [];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return [...formats(node.left), ...formats(node.right)];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...formats(node.whenTrue), ...formats(node.whenFalse)];
    if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map(span => `0${span.literal.text}`).join('')];
    if (ts.isIdentifier(node) && variables.has(node.text)) return formats(variables.get(node.text)!);
    if (['erase', 'erasure-orchestration'].includes(module) && node.getText(source) === 'request.accountClaimRefusalReason') return ['UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'];
    // Housekeeping preserves only values already checked against this same set.
    if (module === 'alias' && node.getText(source) === 'row.notes') return [];
    if (module === 'requests' && ['evidence.notes', 'notes'].includes(node.getText(source))) return []; // Validated by the guarded completion/failure helpers.
    throw new Error(`Unreviewed ledger note expression: ${node.getText(source)}`);
  };
  const notes: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'notes') notes.push(...formats(node.initializer));
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'notes') notes.push(...formats(node.name));
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(notes.length).toBeGreaterThan(0);
  for (const note of notes) expect(isFixedRequestNote(note), `${file}: ${note}`).toBe(true);
});
it('the closed set accepts no arbitrary suffix, prefix or personal text', () => {
  expect(FIXED_REQUEST_NOTES.length).toBeGreaterThan(0);
  for (const note of FIXED_REQUEST_NOTES.filter((value): value is string => typeof value === 'string')) {
    expect(isFixedRequestNote(`${note} ada@example.com`)).toBe(false);
    expect(isFixedRequestNote(`ada@example.com ${note}`)).toBe(false);
  }
  expect(isFixedRequestNote('Export completed: ada@example.com')).toBe(false);
});
