/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { RETENTION_REASONS, retentionNote } from "@/lib/data-subject-rights/retention";
import { FIXED_REQUEST_NOTES, isFixedRequestNote } from '@/lib/data-subject-rights/alias';

// Drift contract over every ledger note writer, including conditional branches.
// The source determines formats, never the allowlist. Nonliteral slots are
// sampled with a count; unknown free-text additions fail the closed allowlist.
function assertNoteFormats(module: string, text: string) {
  const file = module === 'watchdog' ? 'src/inngest/data-subject-request-watchdog.ts' : `src/lib/data-subject-rights/${module}.ts`;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const host = ts.createCompilerHost({});
  host.getSourceFile = name => name === file ? source : undefined;
  const checker = ts.createProgram([file], { noLib: true, noResolve: true }, host).getTypeChecker();
  const noteExpressions: ts.Expression[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
      if ((ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === 'notes') noteExpressions.push(node.initializer);
    }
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
    if (module === 'erasure-orchestration' && ts.isCallExpression(node) && node.expression.getText(source) === 'retentionNote' && node.arguments.length === 2 && node.arguments[0].getText(source) === 'reason') {
      const binding = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
      const declaration = binding && ts.isImportSpecifier(binding) ? binding.parent.parent.parent : undefined;
      if (!binding || !ts.isImportSpecifier(binding) || binding.propertyName || !declaration || !ts.isImportDeclaration(declaration) || declaration.moduleSpecifier.getText(source) !== '"./retention"') throw new Error('Unreviewed retention note binding');
      return formats(node.arguments[1]).flatMap(fallback => [fallback, ...RETENTION_REASONS.map(reason => retentionNote(reason, fallback))]);
    }
    if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map(span => `0${span.literal.text}`).join('')];
    if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const) && declaration.initializer) return formats(declaration.initializer);
    }
    if (['erase', 'erasure-orchestration'].includes(module) && node.getText(source) === 'request.accountClaimRefusalReason') return ['UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY'];
    // Housekeeping preserves only values already checked against this same set.
    if (module === 'alias' && node.getText(source) === 'row.notes' && ts.isConditionalExpression(node.parent) &&
        node.parent.whenTrue === node && node.parent.condition.getText(source).replace(/\s/g, '') === 'row.subjectEmail===key&&isFixedRequestNote(row.notes)') return [];
    let enclosing: ts.Node | undefined = node;
    while (enclosing && !ts.isFunctionDeclaration(enclosing)) enclosing = enclosing.parent;
    const helper = enclosing && ts.isFunctionDeclaration(enclosing) ? enclosing.name?.text : undefined;
    // These exact helper bodies and validation predicates have independent digest guards.
    if (module === 'requests' && node.getText(source) === 'evidence.notes' && helper === 'completeErasureRequest') return [];
    if (module === 'requests' && ts.isIdentifier(node) && node.text === 'notes' && ['progressErasureRequest', 'failErasureRequest'].includes(helper ?? '')) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      if (symbol?.valueDeclaration && ts.isParameter(symbol.valueDeclaration)) return [];
    }
    if (module === 'alias' && ts.isIdentifier(node) && node.text === 'notes' && helper === 'rewriteDiscoveredLedger') {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      const binding = symbol?.valueDeclaration;
      if (binding && ts.isBindingElement(binding) && ts.isVariableDeclaration(binding.parent.parent) && binding.parent.parent.initializer?.getText(source) === 'delta') {
        const initializer = binding.parent.parent.initializer;
        const declaration = checker.getSymbolAtLocation(initializer)?.valueDeclaration;
        if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer?.getText(source) === 'canonicalLedgerDelta(row, plain)') return [];
      }
    }
    throw new Error(`Unreviewed ledger note expression: ${node.getText(source)}`);
  };
  const notes = noteExpressions.flatMap(formats);
  expect(notes.length).toBeGreaterThan(0);
  for (const note of notes) expect(isFixedRequestNote(note), `${file}: ${note}`).toBe(true);
}
it.each(['alias', 'requests', 'erase', 'erasure-orchestration', 'export', 'watchdog'])('enumerates every %s ledger note format', module =>
  assertNoteFormats(module, readFileSync(module === 'watchdog' ? 'src/inngest/data-subject-request-watchdog.ts' : module === 'erase' ? 'tests/fixtures/data-subject-legacy-erasure.txt' : `src/lib/data-subject-rights/${module}.ts`, 'utf8')));
it.each(['notes', "'notes'", '"notes"', "['notes']", '["notes"]'])('rejects private text in the %s property', key => {
  expect(() => assertNoteFormats('requests', `const data = { notes: 'Erasure in progress', ${key}: 'ada@example.com' };`)).toThrow();
});
it('resolves each note identifier in its lexical scope', () => {
  for (const kind of ['let', 'var']) expect(() => assertNoteFormats('requests', `${kind} notes = 'Erasure in progress'; notes = subjectEmail; write({ notes });`)).toThrow();
  expect(() => assertNoteFormats('requests', `const notes = 'Erasure in progress'; const alias = notes; write({ notes: alias });`)).not.toThrow();
  expect(() => assertNoteFormats('requests', `{ const notes = 'ada@example.com'; write({ notes }); } { const notes = 'Erasure in progress'; write({ notes }); }`)).toThrow();
});
it('requires the historical-note allowlist before preserving row.notes', () => {
  const text = readFileSync('src/lib/data-subject-rights/alias.ts', 'utf8');
  expect(text).toContain(' && isFixedRequestNote(row.notes)');
  expect(() => assertNoteFormats('alias', text.replace(' && isFixedRequestNote(row.notes)', ''))).toThrow();
});
it('the closed set accepts no arbitrary suffix, prefix or personal text', () => {
  expect(FIXED_REQUEST_NOTES.length).toBeGreaterThan(0);
  for (const note of FIXED_REQUEST_NOTES.filter((value): value is string => typeof value === 'string')) {
    expect(isFixedRequestNote(`${note} ada@example.com`)).toBe(false);
    expect(isFixedRequestNote(`ada@example.com ${note}`)).toBe(false);
  }
  expect(isFixedRequestNote('Export completed: ada@example.com')).toBe(false);
});

it.each(['requests', 'alias'])('rejects unguarded note forwarding in %s', module => {
  expect(() => assertNoteFormats(module, "const safe = { notes: 'Erasure in progress' }; function unrelated(notes: string) { write({ notes }); }")).toThrow();
});

it('rejects private slots replacing the exact copied-identity retention suffix', () => {
  const text = readFileSync('src/lib/data-subject-rights/erasure-orchestration.ts', 'utf8');
  expect(() => assertNoteFormats('erasure-orchestration', text.replace('from "./retention"', 'from "./other"'))).toThrow();
  for (const replacement of ['subjectEmail', 'request.subjectEmail']) {
    expect(() => assertNoteFormats('erasure-orchestration', text.replace("retentionNote(reason,", "retentionNote(" + replacement + ","))).toThrow();
  }
});
