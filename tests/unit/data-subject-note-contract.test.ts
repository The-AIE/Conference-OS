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
function assertNoteFormats(module: string, text: string) {
  const file = module === 'watchdog' ? 'src/inngest/data-subject-request-watchdog.ts' : `src/lib/data-subject-rights/${module}.ts`;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const variables = new Map<string, ts.Expression>();
  const noteExpressions: ts.Expression[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) variables.set(node.name.text, node.initializer);
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === 'notes') noteExpressions.push(node.initializer);
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'notes') noteExpressions.push(node.name);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const formats = (node: ts.Expression): string[] => {
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return formats(node.expression);
    if (ts.isIdentifier(node) && node.text === 'undefined') return [];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return [...formats(node.left), ...formats(node.right)];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...formats(node.whenTrue), ...formats(node.whenFalse)];
    if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map(span => `0${span.literal.text}`).join('')];
    if (ts.isIdentifier(node) && variables.has(node.text)) return formats(variables.get(node.text)!);
    if (module === 'erase' && node.getText(source) === 'request.accountClaimRefusalReason') return ['UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'];
    // Housekeeping preserves only values already checked against this same set.
    if (module === 'alias' && node.getText(source) === 'row.notes') return [];
    throw new Error(`Unreviewed ledger note expression: ${node.getText(source)}`);
  };
  const notes = noteExpressions.flatMap(formats);
  expect(notes.length).toBeGreaterThan(0);
  for (const note of notes) expect(isFixedRequestNote(note), `${file}: ${note}`).toBe(true);
}
it.each(['alias', 'requests', 'erase', 'export', 'watchdog'])('enumerates every %s ledger note format', module =>
  assertNoteFormats(module, readFileSync(module === 'watchdog' ? 'src/inngest/data-subject-request-watchdog.ts' : `src/lib/data-subject-rights/${module}.ts`, 'utf8')));
it.each(['notes', "'notes'", '"notes"'])('rejects private text in the %s property', key => {
  expect(() => assertNoteFormats('requests', `const data = { notes: 'Erasure in progress', ${key}: 'ada@example.com' };`)).toThrow();
});
it('the closed set accepts no arbitrary suffix, prefix or personal text', () => {
  expect(FIXED_REQUEST_NOTES.length).toBeGreaterThan(0);
  for (const note of FIXED_REQUEST_NOTES.filter((value): value is string => typeof value === 'string')) {
    expect(isFixedRequestNote(`${note} ada@example.com`)).toBe(false);
    expect(isFixedRequestNote(`ada@example.com ${note}`)).toBe(false);
  }
  expect(isFixedRequestNote('Export completed: ada@example.com')).toBe(false);
});
