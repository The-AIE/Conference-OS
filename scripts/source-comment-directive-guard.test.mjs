/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSources as mcp } from './check-mcp-handlers-split.mjs';
import { normalizeDeclarationText } from './source-comment-directive-guard.mjs';
import { evaluateSources as middleware } from './check-middleware-split.mjs';

const directives = [
  '// eslint-disable-next-line no-console', '// eslint-disable-line no-console',
  '/* eslint-disable no-console */', '/* eslint-enable no-console */',
  '/* eslint no-console: off */', '/* global external */', '/* exported external */',
  '// @ts-expect-error', '// @ts-ignore', '// @ts-check', '// @ts-nocheck',
  '/* istanbul ignore next */', '/* c8 ignore next */', '/* v8 ignore next */',
  '// prettier-ignore', '/* webpackChunkName: "part" */', '/* webpackIgnore: true */',
  '/* @__PURE__ */', '/*#__PURE__*/', '/* @__NO_SIDE_EFFECTS__ */',
  '/* turbopackIgnore: true */', '/* turbopackChunkName: "part" */',
  '// gitleaks:allow', '// nosemgrep', '// deepcode ignore Example',
  '// snyk ignore Example', '// noqa', '// nolint', '// NOSONAR', '// biome-ignore lint',
  '// @vite-ignore', '// @next/codemod',
  '// custom-ignore', '// custom-allow', '// custom-disable', '// custom-enable',
  '// custom-nocheck', '// custom-expect-error', '// custom-nolint',
  '// custom-nosemgrep', '// custom-noqa', '// custom-pragma', '// custom:allow',
];

for (const [name, evaluate] of [['MCP', mcp], ['middleware', middleware]]) {
  for (const directive of directives.flatMap((comment) => {
    const body = comment.replace(/^\/\/ ?|^\/\* ?| ?\*\/$/g, '');
    return [comment, `// Explanation before ${body}`, `/* Explanation\n * ${body} */`, `/** Explanation\n * ${body}\n */`];
  })) {
    test(`${name} rejects added, removed, edited and moved ${directive}`, () => {
      const plain = 'function alpha() {\n  first();\n  second();\n}\nfunction beta() {}\n';
      const leading = `${directive}\n${plain}`;
      const inner = plain.replace('  first();', `  ${directive}\n  first();`);
      const later = plain.replace('  second();', `  ${directive}\n  second();`);
      const other = plain.replace('function beta', `${directive}\nfunction beta`);
      const status = (before, after) => evaluate(before, [{ name: 'part.ts', source: after }]).status;
      assert.equal(status(leading, leading), 'ok');
      assert.equal(status(inner, inner), 'ok');
      for (const guarded of [leading, inner]) {
        assert.equal(status(guarded, plain), 'mismatch', 'removed');
        assert.equal(status(plain, guarded), 'mismatch', 'added');
        assert.equal(status(guarded, guarded.replace(directive, directive.replace(/^([/][/*])/, '$1 '))), 'mismatch', 'edited');
      }
      for (const moved of [inner, later, other]) assert.equal(status(leading, moved), 'mismatch', 'moved from leading');
      assert.equal(status(inner, later), 'mismatch', 'moved between statements');
    });
  }
  test(`${name} preserves trailing directives and next-line attachment`, () => {
    const plain = 'const alpha = 1;\nconst beta = 2;\n';
    const guarded = plain.replace('1;', '1; // eslint-disable-line');
    const moved = plain.replace('2;', '2; // eslint-disable-line');
    assert.equal(evaluate(guarded, [{ name: 'part.ts', source: plain }]).status, 'mismatch');
    assert.equal(evaluate(guarded, [{ name: 'part.ts', source: moved }]).status, 'mismatch');
    const leading = '// @ts-expect-error\n' + plain;
    assert.equal(evaluate(leading, [{ name: 'part.ts', source: leading.replace('-error\n', '-error\n\n') }]).status, 'mismatch');
  });
  test(`${name} permits ordinary prose edits containing control verbs`, () => {
    for (const prose of ['Allow retries.', 'Ignore stale results.', 'Disable retries.', 'Enable retries.', 'Use a pragma when necessary.']) {
      const before = `// ${prose}\nfunction alpha() { return 1; }`;
      const after = before.replace(prose, `${prose} Explain the reason.`);
      assert.equal(evaluate(before, [{ name: 'part.ts', source: after }]).status, 'ok', prose);
    }
  });
  test(`${name} pins following line controls to the preceding declaration when split`, () => {
    for (const directive of ['// eslint-disable-next-line no-console', '// @ts-expect-error']) {
      const alpha = 'const alpha = 1;';
      const beta = `${directive}\nconst beta = 2;`;
      const before = `${alpha}\n${beta}`;
      assert.equal(evaluate(before, [{ name: 'part.ts', source: before }]).status, 'ok');
      assert.equal(evaluate(before, [{ name: 'alpha.ts', source: alpha }, { name: 'beta.ts', source: beta }]).status, 'mismatch');
      assert.equal(evaluate(before, [{ name: 'part.ts', source: `${beta}\n${alpha}` }]).status, 'mismatch');
    }
  });
}

test('shared normalization ignores explanatory prose and formatting but anchors each directive to code', () => {
  const original = '/** Old explanation. */\nfunction alpha() {\n// @ts-ignore\nfirst();\nsecond();\n}';
  const rewritten = original.replace('Old explanation.', 'Clearer\n * explanation.').replace('first();', '  first( );');
  assert.equal(normalizeDeclarationText(original), normalizeDeclarationText(rewritten));
  assert.notEqual(normalizeDeclarationText(original), normalizeDeclarationText(original.replace('// @ts-ignore\nfirst();', 'first();\n// @ts-ignore')));
  assert.equal(normalizeDeclarationText('const text = "// @ts-ignore"; // ordinary'), normalizeDeclarationText('const text = "// @ts-ignore";'));
});

test('inline magic comments stay attached to their expression, not just the enclosing declaration', () => {
  for (const directive of ['/* @__PURE__ */', '/* webpackChunkName: "part" */', '/* webpackIgnore: true */']) {
    const before = `const alpha = [${directive} import('one'), import('two')];`;
    const after = `const alpha = [import('one'), ${directive} import('two')];`;
    assert.notEqual(normalizeDeclarationText(before), normalizeDeclarationText(after));
  }
});
